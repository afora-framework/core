import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	outputOf,
	type Principal,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "@afora/core";
import {
	type RoomDeclaration,
	type RoomsSettings,
	roomsOf,
	type WebSocketHooks,
	type WsHub,
	websocket,
	wsHub,
} from "../src/index";
import { type RoomsHost, roomsHostOf } from "../src/rooms";

const NoDoc = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoDoc",
	message: "There is no such document.",
});

// Shared by the applications of a test, which have one store.
class Doc extends entityOf(
	blueprintOf((ctx) => ({
		ownerId: ctx.string,
		shopId: ctx.string,
		slug: ctx.string,
	})),
	{ change: ["ownerId"] },
) {}

export const Cursor = blueprintOf((ctx) => ({
	cursor: ctx.integer,
	typing: ctx.optional.boolean,
}));
const Person = blueprintOf((ctx) => ({ name: ctx.string }));

export const person = (
	subject: string,
	shopId = "north",
	scopes: readonly string[] = ["docs:read"],
): Principal => ({
	subject,
	scopes,
	claims: { shopId, email: `${subject}@example.com` },
});

const member: RoomDeclaration["member"] = {
	view: Person,
	of: ({ principal }) => ({ name: principal?.subject ?? "someone" }),
};

/** Documents of people and of shops, with rooms, on one process. */
export function office({
	hub = wsHub(),
	provider = inMemoryProvider(),
	doc = {},
	settings = {},
	hooks = {},
}: {
	hub?: WsHub;
	provider?: ReturnType<typeof inMemoryProvider>;
	/** Over the declaration of `docs/{id}`. */
	doc?: Partial<RoomDeclaration>;
	settings?: Partial<RoomsSettings>;
	hooks?: WebSocketHooks;
} = {}) {
	const Docs = repositoryOf({
		entity: Doc,
		actions: ["create", "findById", "update", "delete"],
	});
	const ShopDocs = repositoryOf({
		entity: Doc,
		actions: ["findById", "findMany"],
		scope: { key: "shopId", context: "shopId" },
		scans: "allow",
	});
	const std = StdUseCases.context;
	class FindShopDoc extends useCaseOf({
		name: "FindShopDoc",
		blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
		response: blueprintOf((ctx) => ({ slug: ctx.string })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { ShopDocs },
		errors: [NoDoc],
		route: { method: "get", path: "/shop/by/{slug}" },
		access: {
			scopes: ["docs:read"],
			tenant: { context: "shopId" },
			context: { shopId: "claims.shopId" },
		},
	}) {
		override async execute() {
			const { slug } = this.input;
			const [doc] = await this.dependencies.ShopDocs.findMany({
				where: { slug },
			});
			if (!doc) throw new NoDoc({ source: "FindShopDoc" });
			return { slug: doc.slug };
		}
	}
	const useCases = {
		GetDoc: std.get(Docs, {
			name: "GetDoc",
			owner: { key: "ownerId", context: "ownerId" },
			route: { method: "get", path: "/docs/{id}" },
			access: { context: { ownerId: "subject" } },
		}),
		GetShopDoc: std.get(ShopDocs, {
			name: "GetShopDoc",
			route: { method: "get", path: "/shop/{id}" },
			access: {
				scopes: ["docs:read"],
				tenant: { context: "shopId" },
				context: { shopId: "claims.shopId" },
			},
		}),
		FindShopDoc,
	};
	const Desk = commandOf({
		name: "Desk",
		useCases: {
			get: useCases.GetDoc,
			shop: useCases.GetShopDoc,
			slug: useCases.FindShopDoc,
		},
	});
	const rooms = roomsOf({
		name: "office",
		hub,
		rooms: {
			"docs/{id}": {
				access: "Desk.get",
				tenant: false,
				state: Cursor,
				member,
				...doc,
			},
			"shop/{slug}": { access: "Desk.slug", member },
			lobby: { access: { public: true } },
		},
		...settings,
	});
	const Live = outputOf({
		name: "Live",
		commands: [Desk],
		pipe: [websocket({}, { ...hooks, rooms })],
	});
	const App = applicationOf({
		name: "office",
		entities: { Doc },
		repositories: { Docs, ShopDocs },
		useCases,
		commands: { Desk },
		outputs: { Live },
		provider,
	});
	const endpoint = App.outputs.Live.build();
	return {
		App,
		Desk,
		hub,
		rooms,
		provider,
		endpoint,
		async doc(ownerId = "ana", shopId = "north", slug = "plan") {
			const { id } = await App.repositories.Docs.create(
				new Doc({ ownerId, shopId, slug }),
			);
			return id as string;
		},
		/** Gives the document to another owner. */
		async give(id: string, ownerId: string) {
			const doc = await App.repositories.Docs.findById(id);
			doc?.change.ownerId(ownerId);
			await App.repositories.Docs.update(doc as Doc);
		},
		/** What the messages of a room with no tenant go through. */
		topic(room: string) {
			const host = roomsHostOf(rooms) as RoomsHost;
			const { kind } = host.find(room) as NonNullable<
				ReturnType<RoomsHost["find"]>
			>;
			return host.topicOf(kind, room, null);
		},
		remove: (id: string) => App.repositories.Docs.delete(id),
		/** A client: what it was sent, and what it asks. */
		connect(
			principal?: Principal | null,
			options: Omit<
				Parameters<typeof endpoint.session>[1] & object,
				"principal"
			> = {},
		) {
			// biome-ignore lint/suspicious/noExplicitAny: frames of any shape
			const sent: any[] = [];
			const session = endpoint.session(
				{ send: (text) => sent.push(JSON.parse(text)) },
				{ ...options, principal },
			);
			let ids = 0;
			return {
				sent,
				session,
				async ask(message: object) {
					const id = ++ids;
					await session.message(JSON.stringify({ id, ...message }));
					return sent.find((frame) => frame.id === id);
				},
				/** The pushes of `room`. */
				pushes: (room: string) => sent.filter((frame) => frame.room === room),
			};
		},
	};
}

export async function until(done: () => boolean, ms = 4000) {
	const end = performance.now() + ms;
	while (!done()) {
		if (performance.now() > end) throw new Error("It did not happen in time.");
		await Bun.sleep(5);
	}
}
