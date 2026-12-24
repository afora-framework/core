import { describe, expect, expectTypeOf, test } from "bun:test";
import { outboxEvents } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	type EventPolicyOptions,
	ExceptionLayers,
	entityOf,
	eventOf,
	InvalidApplicationDeclaration,
	InvalidEventPayload,
	inMemoryProvider,
	publishEvents,
	recordOf,
	repositoryOf,
	Serial,
	TenantMismatch,
	UnregisteredApplicationReference,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { Password } from "../../std/properties/password";
import { eventsOf, memoryPublisher } from "../../testing/index";

const Address = recordOf(
	blueprintOf((ctx) => ({ city: ctx.string, door: ctx.optional.string })),
	{ name: "Address", sensitive: ["door"] },
);
const PublishedPayload = blueprintOf((ctx) => ({
	postId: ctx.id,
	shopId: ctx.string,
	title: ctx.text,
	city: ctx.string,
}));

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		shopId: ctx.string,
		phone: ctx.string,
		password: ctx.password,
		address: Address,
	})),
	{
		name: "Post",
		sensitive: ["phone"],
		change: ["title", "shopId"],
		emits: () => [Published, Plain],
	},
) {
	publish(): this {
		this.emit(Published);
		return this;
	}
	raise(event: EventDefinition): this {
		this.emit(event);
		return this;
	}
}
const Published: EventDefinition = eventOf("published", Post, {
	payload: PublishedPayload,
	from: { postId: "id", city: "address.city" },
});
const Plain: EventDefinition = eventOf("plain", Post);

const password = (await Password.hash("Str0ng!Pass")).value;
const given = {
	title: "First",
	shopId: "north",
	phone: "555-0100",
	password,
	address: { city: "Recife", door: "secret-door" },
};

const Posts = repositoryOf({
	entity: Post,
	actions: ["create", "update", "count"],
});
const Deliveries = deliveriesOf();
class Note extends entityOf(
	blueprintOf((ctx) => ({ postId: ctx.id, title: ctx.string })),
	{ name: "Note" },
) {}
const Notes = repositoryOf({ entity: Note, actions: ["create", "findMany"] });

type Writes = {
	create(post: Post): Promise<Post>;
	update(post: Post): Promise<Post>;
};
const noteOnPublished = {
	on: "Post.published",
	run: "Desk.note",
	input: { postId: "$event.postId", title: "$event.title" },
} as const;

function blog(
	act: (posts: Writes) => Promise<void>,
	{
		events = undefined as unknown,
		subscriptions = undefined as object | undefined,
		posts = Posts as unknown,
		scoped = false,
	} = {},
) {
	class Act extends useCaseOf({
		name: "Act",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ done: ctx.boolean })),
		dependencies: { posts: posts as typeof Posts },
		...((scoped
			? { context: blueprintOf((ctx) => ({ shopId: ctx.string })) }
			: {}) as object),
	}) {
		override async execute({ posts = this.dependencies.posts } = {}) {
			await act(posts as unknown as Writes);
			return { done: true };
		}
	}
	const Blog = commandOf({
		name: "Blog",
		useCases: { act: Act },
		...((scoped
			? { context: blueprintOf((ctx) => ({ shopId: ctx.string })) }
			: {}) as object),
		transaction: true,
		...(events === undefined ? {} : { events: events as never }),
	});
	const Desk = commandOf({
		name: "Desk",
		useCases: (ctx) => ({ note: ctx.create(Notes) }),
	});
	const broker = memoryPublisher();
	const App = applicationOf({
		name: "blog",
		provider: inMemoryProvider(),
		records: { Address },
		blueprints: { PublishedPayload },
		entities: { Post, Note, Delivery },
		repositories: { Posts: posts as typeof Posts, Notes, Deliveries },
		commands: { Blog, Desk },
		publishers: { broker },
		delivery: { repository: Deliveries },
		...(subscriptions === undefined
			? {}
			: { subscriptions: subscriptions as never }),
	});
	return { App, broker };
}

describe("an event with a payload (#417)", () => {
	test("an event without a payload has none, on the occurrence, to a publisher and in the store (#417)", async () => {
		const [event] = new Post(given).raise(Plain).pullEvents();
		expect(Object.keys(event ?? {})).toEqual(["name", "entity", "handle"]);
		for (const policy of [publishEvents, outboxEvents] as const) {
			const { App, broker } = blog(
				async (posts) => {
					await posts.create(new Post(given).raise(Plain));
				},
				{ events: policy({ publisher: "broker", topic: "p/{id}" }) },
			);
			await App.commands.Blog.run("act", {});
			await App.deliveries.drain();
			const published = broker.published[0]?.event;
			expect(Object.keys(published ?? {}).sort()).toEqual([
				"command",
				"entity",
				"name",
				"operation",
			]);
			expect(published?.entity).toMatchObject({ title: "First" });
		}
	});

	test("emit takes the payload from the entity as it is then, frozen (#417)", () => {
		const post = new Post(given).publish();
		post.change.title("Second");
		post.publish();
		const [first, second] = post.pullEvents();
		expect(first?.payload).toEqual({
			postId: post.id,
			shopId: "north",
			title: "First",
			city: "Recife",
		});
		expect(second?.payload?.title).toBe("Second");
		expect(first?.entity).toBe(post);
		expect(Object.isFrozen(first?.payload)).toBe(true);
	});

	test("from may be a function of the entity, and the handler gets the payload (#417)", async () => {
		const seen: unknown[] = [];
		const Loud = eventOf("loud", Post, {
			payload: blueprintOf((ctx) => ({ title: ctx.string })),
			from: (post) => {
				expectTypeOf(post).toEqualTypeOf<Post>();
				return { title: post.title.toUpperCase() };
			},
			handler: async (post, { payload, logger }) => {
				expectTypeOf(payload.title).toEqualTypeOf<string>();
				seen.push(post.title, payload.title, typeof logger.info);
			},
		});
		const post = new Post(given).raise(Loud);
		post.change.title("Second");
		await post.pullEvents()[0]?.handle();
		expect(seen).toEqual(["Second", "FIRST", "function"]);
	});

	test("an invalid payload throws at emit with its issues, in the entity layer, and queues nothing (#417)", () => {
		const Wrong = eventOf("wrong", Post, {
			payload: blueprintOf((ctx) => ({ id: ctx.id, title: ctx.email })),
			from: (post) => ({ id: "no id", title: post.title }),
		});
		const post = new Post(given);
		let thrown: unknown;
		try {
			post.raise(Wrong);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(InvalidEventPayload);
		const error = thrown as InstanceType<typeof InvalidEventPayload>;
		expect(error.layer).toBe(ExceptionLayers.Entity);
		expect(error.source).toBe("wrong");
		expect(error.details.issues.map(({ path }) => path)).toEqual([
			["id"],
			["title"],
		]);
		expect(post.pullEvents()).toEqual([]);
	});

	test("a change or a destroy whose event has an invalid payload is undone, with none of its events (#417)", () => {
		class Item extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{
				change: ["name"],
				onUpdate: () => [Seen, Changed],
				onDelete: () => Changed,
			},
		) {}
		const Seen: EventDefinition = eventOf("seen", Item);
		const Changed: EventDefinition = eventOf("changed", Item, {
			payload: blueprintOf((ctx) => ({ name: ctx.email })),
		});
		const item = new Item({ name: "one" });
		const before = JSON.stringify(item);
		expect(() => item.change.name("two")).toThrow(InvalidEventPayload);
		expect(() => item.destroy()).toThrow(InvalidEventPayload);
		expect(JSON.stringify(item)).toBe(before);
		expect(item.pullEvents()).toEqual([]);
		item.change.name("a@b.co");
		expect(item.pullEvents().map(({ name }) => name)).toEqual([
			"seen",
			"changed",
		]);
	});

	test("the id the database assigns is in the payload of onCreate (#417)", async () => {
		class Ticket extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{
				id: Serial,
				onCreate: () => Opened,
			},
		) {}
		const Opened: EventDefinition = eventOf("opened", Ticket, {
			payload: blueprintOf((ctx) => ({ id: ctx.integer })),
		});
		const Tickets = repositoryOf({
			entity: Ticket,
			actions: ["create"],
			provider: inMemoryProvider(),
		});
		const ticket = await Tickets.create({ name: "one" });
		expect(ticket.pullEvents()[0]?.payload).toEqual({ id: 1 });
	});

	test("sensitive values follow the blueprint of the payload: masked, or refused when copied into a key that is not (#417)", () => {
		const Secret = eventOf("secret", Post, {
			payload: blueprintOf((ctx) => ({
				password: ctx.password,
				address: Address,
			})),
		});
		const [event] = new Post(given).raise(Secret).pullEvents();
		expect(JSON.stringify(event?.payload)).not.toContain(password);
		expect(JSON.stringify(event?.payload)).not.toContain("secret-door");
		expect(event?.payload).toMatchObject({ address: { city: "Recife" } });
		for (const from of [
			{ text: "phone" },
			{ text: "password" },
			{ text: "address.door" },
		]) {
			expect(() =>
				eventOf("leak", Post, {
					payload: blueprintOf((ctx) => ({ text: ctx.string })),
					from,
				}),
			).toThrow("which is sensitive");
		}
	});

	test("a payload that cannot be taken from the entity is refused when declared (#417)", () => {
		const payload = blueprintOf((ctx) => ({ title: ctx.string }));
		for (const options of [
			{},
			{ payload: {} },
			{ payload: PublishedPayload },
			{ payload, from: { title: "name" } },
			{ payload, from: { title: "title.length" } },
			{ payload, from: { other: "title" } },
			{ payload, from: { title: 1 } },
			{ payload, from: "title" },
			{ payload, form: {} },
			{ payload, handler: 1 },
		]) {
			expect(() => eventOf("bad", Post, options as never)).toThrow(TypeError);
		}
	});
});

describe("where the payload goes (#417)", () => {
	/** Written, then changed: the payload is of the emit, whatever the entity becomes. */
	const act = async (posts: Writes) => {
		const post = new Post(given).publish();
		post.change.title("Written");
		await posts.create(post.raise(Plain));
		post.change.title("Later");
	};

	for (const [name, policy, entity] of [
		["publishEvents", publishEvents, "Later"],
		["outboxEvents", outboxEvents, "Written"],
	] as const) {
		test(`${name} gives the payload of the emit, and the entity of an event without one as today (#417)`, async () => {
			const { App, broker } = blog(act, {
				events: policy({
					publisher: "broker",
					topic: "posts/{id}",
				} as EventPolicyOptions & { publisher: string; topic: string }),
			});
			await App.commands.Blog.run("act", {});
			await App.deliveries.drain();
			const [published, plain] = broker.published;
			expect(published?.event.payload).toMatchObject({ title: "First" });
			expect(published?.event.entity).toBeNull();
			expect(published?.topic).toBe(
				`posts/${published?.event.payload?.postId}`,
			);
			expect(plain?.event.entity).toMatchObject({ title: entity });
			expect(JSON.stringify(published)).not.toContain("phone");
			// What a consumer receives is what the same blueprint takes.
			const received = await PublishedPayload["~standard"].validate(
				published?.event.payload,
			);
			expect(received.issues).toBeUndefined();
		});
	}

	test("execute gives the payload with the events, for an outbox of your own (#417)", async () => {
		const { App } = blog(act);
		const { events } = await App.commands.Blog.execute("act", {});
		expect(events.map(({ payload }) => payload?.title)).toEqual([
			"First",
			undefined,
		]);
	});

	test("eventsOf gives the declared payload, of an entity and of a publisher (#417)", async () => {
		const [raised] = eventsOf(new Post(given).publish());
		expect(raised?.payload).toMatchObject({ title: "First" });
		const { App, broker } = blog(act, {
			events: publishEvents({ publisher: "broker", topic: "p" }),
		});
		await App.commands.Blog.run("act", {});
		expect(eventsOf(broker)[0]?.payload).toMatchObject({ title: "First" });
	});

	test("a subscription reads the payload of the emit (#417)", async () => {
		const { App } = blog(act, { subscriptions: { noteOnPublished } });
		await App.commands.Blog.run("act", {});
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		const notes = await App.repositories.Notes.findMany();
		expect(notes.map(({ title }) => title)).toEqual(["First"]);
	});

	test("a subscription is checked against the payload, not the entity (#417)", () => {
		for (const title of ["$event.phone", "$event.id", "$event.address.city"]) {
			expect(() =>
				blog(act, {
					subscriptions: {
						noteOnPublished: {
							...noteOnPublished,
							input: { ...noteOnPublished.input, title },
						},
					},
				}),
			).toThrow(InvalidApplicationDeclaration);
		}
	});

	test("an event stored before its payload was declared runs, with what its entity had (#417)", async () => {
		const { App } = blog(async () => {}, {
			subscriptions: { noteOnPublished },
		});
		const post = new Post(given);
		// The row the version without a payload wrote.
		await App.repositories.Deliveries.create({
			kind: "subscription",
			queue: "default",
			target: "noteOnPublished",
			payload: {
				topic: "Post.published",
				event: {
					name: "published",
					command: "Blog",
					operation: "act",
					entity: JSON.parse(JSON.stringify(post)),
				},
			},
			status: "pending",
			dueAt: "2026-01-01T00:00:00.000Z",
			attempts: 0,
		} as never);
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		const [note] = await App.repositories.Notes.findMany();
		expect(note?.toJSON()).toMatchObject({ postId: post.id, title: "First" });
	});

	test("one whose stored entity does not fit the payload is dead, and never read from the entity (#417)", async () => {
		class Entry extends entityOf(
			blueprintOf((ctx) => ({
				authorId: ctx.id,
				email: ctx.optional.string,
				token: ctx.password,
			})),
			{ name: "Entry", emits: () => [Sent, Sealed] },
		) {}
		const Sent: EventDefinition = eventOf("sent", Entry, {
			payload: blueprintOf((ctx) => ({ id: ctx.id, email: ctx.string })),
			from: { id: "authorId" },
		});
		// What the store kept of a sensitive key is its mask.
		const Sealed: EventDefinition = eventOf("sealed", Entry, {
			payload: blueprintOf((ctx) => ({ id: ctx.id, token: ctx.password })),
			from: { id: "authorId" },
		});
		class Reader extends entityOf(
			blueprintOf((ctx) => ({ userId: ctx.id })),
			{ name: "Reader" },
		) {}
		const Readers = repositoryOf({
			entity: Reader,
			actions: ["create", "findMany"],
		});
		const Deliveries = deliveriesOf();
		const run = "Desk.add";
		const input = { userId: "$event.id" };
		const App = applicationOf({
			name: "entries",
			provider: inMemoryProvider(),
			entities: { Entry, Reader, Delivery },
			repositories: { Readers, Deliveries },
			commands: {
				Desk: commandOf({
					name: "Desk",
					useCases: (ctx) => ({ add: ctx.create(Readers) }),
				}),
			},
			delivery: { repository: Deliveries },
			subscriptions: {
				onSent: { on: "Entry.sent", run, input },
				onSealed: { on: "Entry.sealed", run, input },
			},
		});
		const entry = new Entry({ authorId: Bun.randomUUIDv7(), token: password });
		for (const [target, name] of [
			["onSent", "sent"],
			["onSealed", "sealed"],
		]) {
			await App.repositories.Deliveries.create({
				kind: "subscription",
				queue: "default",
				target,
				payload: {
					topic: `Entry.${name}`,
					event: {
						name,
						command: "C",
						operation: "o",
						entity: JSON.parse(JSON.stringify(entry)),
					},
				},
				status: "pending",
				dueAt: "2026-01-01T00:00:00.000Z",
				attempts: 0,
			} as never);
		}
		expect(await App.deliveries.drain()).toMatchObject({ done: 0, dead: 2 });
		expect(await App.repositories.Readers.findMany()).toEqual([]);
		const dead = await App.repositories.Deliveries.findMany({
			where: { queue: "default", status: "dead" },
			orderBy: [{ key: "dueAt" }],
		});
		for (const { lastError } of dead) {
			expect(lastError).toContain("stored before it had a payload");
		}
	});

	test("an event is not stored when its payload is of another tenant (#417)", async () => {
		const Scoped = repositoryOf({
			entity: Post,
			actions: ["create"],
			scope: { key: "shopId", context: "shopId" },
		});
		const { App } = blog(
			async (posts) => {
				const post = new Post({ ...given, shopId: "south" }).publish();
				post.change.shopId("north");
				await posts.create(post);
			},
			{ subscriptions: { noteOnPublished }, posts: Scoped, scoped: true },
		);
		await expect(
			App.commands.Blog.run("act", {}, {
				context: { shopId: "north" },
			} as never),
		).rejects.toThrow(TenantMismatch);
	});

	test("a payload nested to the limit of a value is stored and given back (#417)", async () => {
		let deep: unknown = 1;
		for (let level = 0; level < 60; level++) deep = [deep];
		class Tree extends entityOf(
			blueprintOf((ctx) => ({ data: ctx.json })),
			{
				name: "Tree",
				onCreate: () => Grown,
			},
		) {}
		const Grown: EventDefinition = eventOf("grown", Tree, {
			payload: blueprintOf((ctx) => ({ data: ctx.json })),
		});
		const { eventFromStored, storedEventOf } = await import(
			"../delivery/payload"
		);
		const { publishedOf } = await import("../event-policy/published");
		const [event] = new Tree({ data: deep as never }).pullEvents();
		const published = publishedOf(event as never, "t", {
			command: { commandName: "C" },
			operation: "o",
		} as never);
		const stored = storedEventOf(published);
		expect(eventFromStored(stored)?.event.payload).toEqual({
			data: deep,
		} as never);
	});
});

describe("describe() (#417)", () => {
	test("an event is described with the fields of its payload and where they come from (#417)", () => {
		const { App } = blog(async () => {});
		const events = App.describe().entities.Post?.events?.emits;
		expect(events?.[1]).toEqual({ name: "plain", handler: false });
		expect(events?.[0]).toMatchObject({
			name: "published",
			handler: false,
			payload: {
				ref: "PublishedPayload",
				fields: { title: { kind: "property" } },
				from: { postId: "id", city: "address.city" },
			},
		});
	});

	test("a function is opaque, and a record the application does not register is refused (#417)", () => {
		class Thing extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{
				name: "Thing",
				emits: () => [Moved],
			},
		) {}
		const Moved: EventDefinition = eventOf("moved", Thing, {
			payload: blueprintOf(() => ({ address: Address })),
			from: () => ({ address: { city: "Recife" } }),
		});
		const describeWith = (records: Record<string, typeof Address>) =>
			applicationOf({ name: "a", entities: { Thing }, records }).describe();
		expect(
			describeWith({ Address }).entities.Thing?.events?.emits?.[0]?.payload
				?.from,
		).toBe("opaque");
		expect(() => describeWith({})).toThrow(UnregisteredApplicationReference);
	});
});
