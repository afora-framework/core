import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { type HttpOptions, jwtOf, type SinkStage } from "@afora/core/adapters";
import {
	Delivery,
	deliveriesOf,
	outboxEvents,
	type UseCaseLimit,
} from "@afora/core/experimental";
import {
	type SseHooks,
	type SseOptions,
	sse,
	type WebSocketOptions,
	type WsHub,
	websocket,
	wsHub,
} from "../src/index";

const SECRET = "AFORA_LIVE_TEST_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";
const jwt = jwtOf({ secret: { env: SECRET } });

const LIVE = { everyMs: 20 };
export const HTTP: HttpOptions = { auth: { jwt: { secret: { env: SECRET } } } };

/** The headers a member of `shopId` calls with. */
export const as = async (
	subject: string,
	shopId = "north",
	given: { readonly expiresIn?: number; readonly scopes?: string[] } = {},
) => {
	const { scopes = ["orders:read"], ...rest } = given;
	const token = await jwt.sign({ subject, scopes, claims: { shopId } }, rest);
	return { authorization: `Bearer ${token}` };
};

// Shared by the applications of a test, which have one store.
class Order extends entityOf(
	blueprintOf((ctx) => ({
		memberId: ctx.string,
		shopId: ctx.string,
		title: ctx.string,
		status: ctx.string,
	})),
	{
		change: ["title", "status"],
		onCreate: () => Placed,
		onUpdate: () => Changed,
		onDelete: () => Dropped,
	},
) {}
const Placed: EventDefinition = eventOf("placed", Order);
const Changed: EventDefinition = eventOf("changed", Order);
const Dropped: EventDefinition = eventOf("dropped", Order);

/**
 * Orders of members and of shops, whose events go to
 * `hub`: every topic is one for all of them, which no caller may follow.
 */
export function shop(
	sink: SinkStage<unknown, HttpOptions>,
	{
		hub = wsHub(),
		provider = inMemoryProvider(),
		options = {},
		hooks,
		readMs = 0,
		socket = true,
		limits,
		statuses = {},
	}: {
		hub?: WsHub;
		provider?: ReturnType<typeof inMemoryProvider>;
		options?: Partial<SseOptions>;
		hooks?: SseHooks;
		/** How long the store takes to read a page. */
		readMs?: number;
		/** Whether the WebSocket serves live queries. */
		socket?: boolean;
		/** The `limits` of `ListShop`. */
		limits?: readonly UseCaseLimit[];
		/** The `statuses` of the outputs. */
		statuses?: Record<string, number>;
	} = {},
) {
	let reads = 0;
	let reading = 0;
	let most = 0;
	/** The provider, which counts the pages of orders read. */
	const counted: typeof provider = Object.assign(Object.create(provider), {
		async findMany(...given: Parameters<typeof provider.findMany>) {
			if (given[0].entity !== Order) return provider.findMany(...given);
			reads += 1;
			reading += 1;
			most = Math.max(most, reading);
			try {
				if (readMs > 0) await Bun.sleep(readMs);
				return await provider.findMany(...given);
			} finally {
				reading -= 1;
			}
		},
	});
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "findById", "findPage", "update", "delete"],
		scans: "allow",
	});
	const ShopOrders = repositoryOf({
		entity: Order,
		actions: ["findById", "findPage"],
		scope: { key: "shopId", context: "shopId" },
		scans: "allow",
	});
	const Deliveries = deliveriesOf();
	const std = StdUseCases.context;
	const useCases = {
		CreateOrder: std.create(Orders, { name: "CreateOrder" }),
		UpdateOrder: std.update(Orders, { name: "UpdateOrder" }),
		DeleteOrder: std.delete(Orders, { name: "DeleteOrder" }),
	};
	const queries = {
		ListOpen: std.list(Orders, {
			name: "ListOpen",
			where: ["status"],
			route: { method: "get", path: "/open" },
			access: { public: true },
		}),
		GetOrder: std.get(Orders, {
			name: "GetOrder",
			route: { method: "get", path: "/orders/{id}" },
			access: { public: true },
		}),
		ListMine: std.list(Orders, {
			name: "ListMine",
			owner: { key: "memberId", context: "memberId" },
			route: { method: "get", path: "/mine" },
			access: { context: { memberId: "subject" } },
		}),
		ListShop: std.list(ShopOrders, {
			name: "ListShop",
			...(limits ? { limits } : {}),
			route: { method: "get", path: "/shop" },
			access: {
				scopes: ["orders:read"],
				tenant: { context: "shopId" },
				context: { shopId: "claims.shopId" },
			},
		}),
	};
	const Desk = commandOf({
		name: "Desk",
		useCases: {
			create: useCases.CreateOrder,
			update: useCases.UpdateOrder,
			delete: useCases.DeleteOrder,
		},
		transaction: true,
		events: outboxEvents({ publisher: "live", topic: "orders" }),
	});
	const Reading = commandOf({
		name: "Reading",
		useCases: {
			open: queries.ListOpen,
			get: queries.GetOrder,
			mine: queries.ListMine,
			shop: queries.ListShop,
		},
	});
	const Api = outputOf({
		name: "Api",
		commands: [Reading],
		statuses,
		pipe: [
			sse(
				{
					path: "/events",
					topics: [],
					publisher: "live",
					access: { public: true },
					live: LIVE,
					...options,
				},
				hooks,
			),
			sink,
		],
	});
	const Socket = outputOf({
		name: "Socket",
		commands: [Reading],
		statuses,
		pipe: [
			websocket((socket ? { live: LIVE } : {}) satisfies WebSocketOptions, {
				authenticator: jwt.authenticator(),
			}),
		],
	});
	const App = applicationOf({
		name: "shop",
		entities: { Order, Delivery },
		repositories: { Orders, ShopOrders, Deliveries },
		useCases: { ...useCases, ...queries },
		commands: { Desk, Reading },
		outputs: { Api, Socket },
		publishers: { live: hub },
		delivery: { repository: Deliveries },
		provider: counted,
	});
	const run = async (
		operation: "create" | "update" | "delete",
		input: Record<string, unknown>,
	) => {
		const done = await (
			App.commands.Desk.run as (
				name: string,
				input: unknown,
			) => Promise<unknown>
		)(operation, input);
		await App.deliveries.drain();
		return done;
	};
	return {
		App,
		hub,
		provider,
		build: () => App.outputs.Api.build(),
		socket: () => App.outputs.Socket.build(),
		run,
		reads: () => reads,
		/** The most pages read at once. */
		mostReads: () => most,
		/** Places an order, and gives its id. */
		async place(title: string, given: Record<string, unknown> = {}) {
			const { item } = (await run("create", {
				memberId: "ana",
				shopId: "north",
				status: "open",
				title,
				...given,
			})) as { item: { id: string } };
			return item.id;
		},
	};
}
