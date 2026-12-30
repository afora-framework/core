/** `retrieverOf`: what each caller is given, and what is refused. */
import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	BooleanProperty,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	outputOf,
	repositoryOf,
	resourceOf,
	useCaseOf,
} from "@afora/core";
import { compileRoutes } from "@afora/core/adapters";
import {
	Delivery,
	deliveriesOf,
	flagOf,
	inMemoryFlags,
	operationToolsOf,
	StdFormulas,
} from "@afora/core/experimental";
import {
	RagFormulas,
	type RetrieverOptions,
	retrievalSearch,
	retrieverOf,
} from "@afora/rag/domain";
import { inMemoryVectorStore } from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const { retrievable } = RagFormulas.context;

class Doc extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		status: ctx.text,
		shop: ctx.text,
		ownerId: ctx.text,
	})),
	{
		name: "Doc",
		change: ["title", "status", "ownerId"],
		formulas: [retrievable({ text: ["title"], filters: ["status"] })],
	},
) {}

const READ = { scopes: ["read"] } as const;

function appOf(
	options: Partial<RetrieverOptions> = {},
	scoped = false,
	more: object = {},
) {
	const store = inMemoryVectorStore();
	let embeds = 0;
	const fake = fakeEmbedder();
	const Docs = repositoryOf({
		entity: Doc,
		actions: ["create", "findById", "findCursor", "update", "delete"],
		...(scoped ? { scope: { key: "shop", context: "shopId" } } : {}),
	} as never) as never;
	// it only reads, so the commands that use it need no transaction
	const Readers = repositoryOf({
		entity: Doc,
		actions: ["findById"],
		...(scoped ? { scope: { key: "shop", context: "shopId" } } : {}),
	} as never) as never;
	const Find = retrieverOf(Readers, { access: READ, ...options });
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: blueprintOf((ctx) => ({ query: ctx.string })),
		response: blueprintOf((ctx) => ({ titles: listOf(ctx.string) as never })),
		dependencies: { docs: Find },
		access: { public: true },
		...(scoped
			? { context: blueprintOf((ctx) => ({ shopId: ctx.string })) }
			: {}),
	} as never) {
		async execute() {
			// biome-ignore lint/suspicious/noExplicitAny: built from a repository of any shape
			const self = this as any;
			const { items } = await self.dependencies.docs({
				query: self.input.query,
			});
			return {
				titles: items.map((item: { entity: Doc }) => item.entity.title),
			};
		}
	}
	const Deliveries = deliveriesOf();
	const Content = commandOf({
		name: "Content",
		transaction: true,
		useCases: ((ctx: never) => ({
			...resourceOf(Docs, {
				path: "/docs",
				actions: ["create", "update", "delete"],
				access: {
					create: { public: true },
					update: { public: true },
					delete: { public: true },
					rebuild: { public: true },
				} as never,
			})(ctx),
		})) as never,
	});
	const ByStep = useCaseOf({
		name: "ByStep",
		blueprint: blueprintOf((ctx) => ({ query: ctx.string })),
		response: blueprintOf((ctx) => ({ count: ctx.number })),
		dependencies: { docs: Find },
		access: { public: true },
		steps: [
			{ call: "docs", input: { query: "$input.query" }, as: "found" },
			{ return: { count: "$found.items.length" } },
		],
		...(scoped
			? { context: blueprintOf((ctx) => ({ shopId: ctx.string })) }
			: {}),
	} as never);
	const Search = commandOf({
		name: "Search",
		useCases: { docs: Find, ask: Ask, byStep: ByStep } as never,
	});
	const app = applicationOf({
		name: "docs",
		commands: { Content, Search },
		repositories: { Docs, Readers, Deliveries },
		entities: { Doc, Delivery },
		provider: inMemoryProvider(),
		services: {
			retrieval: retrievalSearch(),
			embedder: () => ({
				name: fake.name,
				dimensions: fake.dimensions,
				embed: (
					texts: readonly string[],
					options?: { readonly as?: "query" | "document" },
				) => {
					embeds++;
					return fake.embed(texts, options);
				},
			}),
			vectorStore: () => store,
		},
		delivery: { repository: Deliveries },
		...more,
		// biome-ignore lint/suspicious/noExplicitAny: built from a repository of any shape
	} as never) as any;
	const { call } = operationToolsOf(
		outputOf({ name: "Api", commands: [app.commands.Search] }).operations,
	);
	const person = (subject: string, scopes = ["read"]) => ({ subject, scopes });
	const ask = async (
		who: string | null,
		input: object = {},
		tool = "search_docs",
		context?: object,
		scopes?: string[],
	) =>
		(await call(tool, { query: "refunds", ...input }, {
			principal: who === null ? null : person(who, scopes),
			...(context ? { context } : {}),
		} as never)) as
			// biome-ignore lint/suspicious/noExplicitAny: the answer of either operation
			any;
	const titles = (answer: {
		value: { items: { entity: { title: string } }[] };
	}) => answer.value.items.map((item) => item.entity.title).sort();
	const add = async (
		title: string,
		ownerId = "ana",
		status = "live",
		shop = "s1",
	) => {
		const { item } = await app.commands.Content.run(
			"create",
			{ title, ownerId, status, ...(scoped ? {} : { shop }) },
			{ context: { shopId: shop } },
		);
		await app.deliveries.drain();
		return item.id as string;
	};
	// biome-ignore lint/suspicious/noExplicitAny: the answer of either operation
	const any = call as any;
	const asked = () => fake.calls.map((call) => call.as);
	return {
		app,
		store,
		ask,
		titles,
		add,
		call: any,
		embeds: () => embeds,
		asked,
	};
}

describe("retrieverOf", () => {
	test("embeds what is indexed as a document and what is asked as a query (#398)", async () => {
		const { app, ask, add, asked } = appOf();
		await add("Refunds are slow", "ana");
		await app.commands.Content.run("rebuild", {});
		expect(new Set(asked())).toEqual(new Set(["document"]));
		const before = asked().length;
		await ask("ana");
		expect(asked().slice(before)).toEqual(["query"]);
	});

	test("refuses a filter the formula does not declare, naming the declared ones (#402)", async () => {
		const { ask, embeds } = appOf();
		const before = embeds();
		const answer = await ask("ana", { filters: { title: "a" } });
		expect(answer.problem.status).toBe(400);
		expect(JSON.stringify(answer)).toContain("filters takes only: status");
		expect(embeds()).toBe(before);
	});

	test("is called by a step, for the caller of the use case (#402)", async () => {
		const { ask, add } = appOf();
		await add("Refunds are slow", "ana");
		await add("Refunds are fast", "bo");
		const answer = await ask("ana", {}, "search_by_step");
		expect(answer.value.count).toBe(2);
		expect((await ask(null, {}, "search_by_step")).problem.status).toBe(401);
	});

	test("is served by a route (#402)", async () => {
		const { app, add } = appOf({
			route: { method: "post", path: "/search" },
		});
		await add("Refunds are slow", "ana");
		const table = compileRoutes(
			outputOf({ name: "Http", commands: [app.commands.Search] }).operations,
			{},
			{ output: { name: "Http", statuses: {} } },
			{
				source: "test",
				authenticator: (request) =>
					request.header("x-who")
						? { subject: request.header("x-who") as string, scopes: ["read"] }
						: null,
			},
		);
		const route = table.routes.find(({ path }) => path.endsWith("/search"));
		const post = async (who?: string) => {
			const result = await route?.handle({
				param: () => undefined,
				query: () => ({}),
				header: (name) =>
					({ "content-type": "application/json", "x-who": who })[
						name.toLowerCase()
					],
				text: () => JSON.stringify({ query: "refunds" }),
			});
			return {
				status: result?.status,
				body: JSON.parse(String(result?.body)),
			};
		};
		expect((await post("ana")).body.items).toHaveLength(1);
		expect((await post("bo")).body.items).toHaveLength(1);
		expect((await post()).status).toBe(401);
	});

	test("asks a verified email when the access does (#403)", async () => {
		const { ask, add, embeds, call } = appOf({
			access: { scopes: ["read"], verified: true },
		});
		await add("Refunds", "ana");
		const before = embeds();
		const refused = await ask("ana");
		expect(refused.problem.status).toBe(403);
		expect(embeds()).toBe(before);
		const verified = await call(
			"search_docs",
			{ query: "refunds" },
			{
				principal: { subject: "ana", scopes: ["read"], emailVerified: true },
			},
		);
		expect(verified.value.items).toHaveLength(1);
		// the same when it is a dependency of a public use case
		expect((await ask("ana", {}, "search_ask")).problem.status).toBe(403);
	});

	test("retrieve as a dependency refuses it (#668)", async () => {
		const { ask, add, embeds, call } = appOf({
			access: { scopes: ["read"], secondFactor: true },
		});
		await add("Refunds", "ana");
		const before = embeds();
		for (const tool of ["search_docs", "search_ask", "search_by_step"]) {
			const refused = await ask("ana", {}, tool);
			expect(refused.problem).toMatchObject({
				title: "SecondFactorRequired",
				status: 403,
			});
		}
		expect(embeds()).toBe(before);
		const principal = { subject: "ana", scopes: ["read"], secondFactor: true };
		const asked = await call("search_ask", { query: "refunds" }, { principal });
		expect(asked.value.titles).toEqual(["Refunds"]);
	});

	// only an output asks a flag: the rule of the core for every dependency
	test("asks the flag of its access through an output, and not as a dependency (#403)", async () => {
		const search = flagOf({
			name: "search",
			field: BooleanProperty,
			default: false,
		});
		const app = appOf({ access: { scopes: ["read"], flag: "search" } }, false, {
			flags: { search },
			flagProvider: inMemoryFlags(),
		});
		await app.add("refunds");
		const refused = await app.ask("ana");
		expect(refused.problem.status).toBe(403);
		expect((await app.ask("ana", {}, "search_ask")).value.titles).toEqual([
			"refunds",
		]);
		expect((await app.ask("ana", {}, "search_by_step")).value.count).toBe(1);
		// what it does ask as a dependency stays asked
		expect(
			(await app.ask("ana", {}, "search_ask", undefined, [])).problem.status,
		).toBe(403);
	});

	test("gives the entities with their scores, the best first (#402)", async () => {
		const app = appOf();
		await app.add("refunds refunds");
		await app.add("shipping times");
		const answer = await app.ask("ana");
		expect(answer.value.items[0].entity.title).toBe("refunds refunds");
		expect(answer.value.items[0].score).toBeGreaterThan(
			answer.value.items[1].score,
		);
	});

	test("is refused over an entity without retrievable, with the line to add (#402)", () => {
		class Plain extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Plain" },
		) {}
		const Plains = repositoryOf({ entity: Plain, actions: ["findById"] });
		expect(() => retrieverOf(Plains, { access: READ })).toThrow(
			'formulas: [retrievable({ text: ["..."] })]',
		);
	});

	test("is refused when declared without access (#403)", () => {
		expect(() => appOf({ access: undefined as never })).toThrow("access");
	});

	test("answers 401 and 403 before anything is embedded (#403)", async () => {
		const app = appOf();
		await app.add("refunds");
		const before = app.embeds();
		expect((await app.ask(null)).problem.status).toBe(401);
		expect(
			(await app.ask("ana", {}, "search_docs", undefined, [])).problem.status,
		).toBe(403);
		// as a dependency of a use case anyone may call
		expect((await app.ask(null, {}, "search_ask")).problem.status).toBe(401);
		expect(
			(await app.ask("ana", {}, "search_ask", undefined, [])).problem.status,
		).toBe(403);
		expect(app.embeds()).toBe(before);
		expect((await app.ask("ana", {}, "search_ask")).value.titles).toEqual([
			"refunds",
		]);
	});

	test("refuses filters that name what the index keeps (#403)", async () => {
		const app = appOf();
		await app.add("refunds");
		for (const key of ["owner", "tenant", "entity", "row"]) {
			const answer = await app.ask("ana", { filters: { [key]: "x" } });
			expect(answer.problem.status).toBe(400);
		}
		expect((await app.ask("ana", { limit: 51 })).problem.status).toBe(400);
	});

	test("searches within the filters, read again from the row (#402)", async () => {
		const app = appOf();
		const id = await app.add("refunds one");
		await app.add("refunds two", "ana", "draft");
		const live = { filters: { status: "live" } };
		expect(app.titles(await app.ask("ana", live))).toEqual(["refunds one"]);
		// changed, and the index not yet told
		await app.app.commands.Content.run("update", { id, status: "draft" });
		expect(app.titles(await app.ask("ana", live))).toEqual([]);
	});

	test("still gives the limit when the index is behind (#403)", async () => {
		const app = appOf();
		const gone: string[] = [];
		for (let at = 0; at < 6; at++) gone.push(await app.add(`refunds ${at}`));
		await app.add("other words here");
		await app.add("more of another thing");
		for (const id of gone) {
			await app.app.commands.Content.run("delete", { id });
		}
		expect((await app.ask("ana", { limit: 2 })).value.items).toHaveLength(2);
	});

	test("gives the limit past many hits dropped on reading (#403)", async () => {
		const app = appOf();
		const gone: string[] = [];
		for (let at = 0; at < 100; at++) {
			gone.push(await app.add(`refunds ${at}`));
		}
		await app.add("other words here");
		await app.add("more of another thing");
		// not drained: the index stays behind
		for (const id of gone) {
			await app.app.commands.Content.run("delete", { id });
		}
		expect((await app.ask("ana", { limit: 2 })).value.items).toHaveLength(2);
	});

	test("gives a tenant only its own rows (#403)", async () => {
		const app = appOf({}, true);
		await app.add("refunds here", "ana", "live", "s1");
		await app.add("refunds there", "ana", "live", "s2");
		for (const [shopId, title] of [
			["s1", "refunds here"],
			["s2", "refunds there"],
		]) {
			const answer = await app.ask("ana", {}, "search_docs", { shopId });
			expect(app.titles(answer)).toEqual([title as string]);
		}
	});

	test("takes the scopes held in the tenant of the call, and no other (#403)", async () => {
		const app = appOf(
			{ access: { scopes: ["read"], tenant: { context: "shopId" } } },
			true,
		);
		await app.add("refunds here", "ana", "live", "s1");
		const { call } = app;
		const as = async (shopId: string) =>
			call(
				"search_docs",
				{ query: "refunds" },
				{
					principal: {
						subject: "ana",
						scopes: [],
						tenants: { s1: ["read"] },
					},
					context: { shopId },
				},
			);
		expect((await as("s1")).value.items).toHaveLength(1);
		expect((await as("s2")).problem.status).toBe(403);
	});

	test("rebuild clears the store of another embedder only when told, never for a tenant (#402)", async () => {
		const app = appOf();
		await app.add("refunds");
		await app.store.clear();
		await app.store.claim({ embedder: "old", dimensions: 3 });
		const rebuild = (input: object, context?: object) =>
			app.app.commands.Content.run("rebuild", input, { context });
		await expect(rebuild({})).rejects.toThrow("old");
		expect((await app.store.identity())?.embedder).toBe("old");
		await rebuild({ force: true });
		expect((await app.store.identity())?.embedder).not.toBe("old");

		const scoped = appOf({}, true);
		await scoped.store.claim({ embedder: "old", dimensions: 3 });
		await expect(
			scoped.app.commands.Content.run(
				"rebuild",
				{ force: true },
				{ context: { shopId: "s1" } },
			),
		).rejects.toThrow("old");
	});

	test("rebuild of a tenant leaves the chunks of another (#403)", async () => {
		const app = appOf({}, true);
		await app.add("refunds here", "ana", "live", "s1");
		await app.add("refunds there", "ana", "live", "s2");
		const before = await app.store.ids?.({
			filter: { tenant: "s2" },
			limit: 10,
		});
		await app.app.commands.Content.run(
			"rebuild",
			{},
			{ context: { shopId: "s1" } },
		);
		expect(
			await app.store.ids?.({ filter: { tenant: "s2" }, limit: 10 }),
		).toEqual(before);
		expect(before).toHaveLength(1);
	});
});

// what an entity with ownable adds: its owner, from the caller
describe("retrieverOf of an ownable entity", () => {
	class Memo extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{
			name: "Memo",
			change: ["title"],
			formulas: [StdFormulas.context.ownable, retrievable({ text: ["title"] })],
		},
	) {}

	function memos(options: Partial<RetrieverOptions> = {}) {
		const Memos = repositoryOf({
			entity: Memo,
			actions: ["create", "findById", "findCursor", "update"],
		});
		const Readers = repositoryOf({ entity: Memo, actions: ["findById"] });
		const Find = retrieverOf(Readers, { access: READ, ...options });
		const Deliveries = deliveriesOf();
		const store = inMemoryVectorStore();
		const app = applicationOf({
			name: "memos",
			commands: {
				Content: commandOf({
					name: "Content",
					transaction: true,
					context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
					useCases: ((ctx: never) => ({
						...resourceOf(Memos, {
							path: "/memos",
							actions: ["create"],
							access: {
								create: { context: { userId: "subject" } },
								rebuild: { public: true },
							},
						})(ctx),
					})) as never,
				}),
				Search: commandOf({
					name: "Search",
					useCases: { memos: Find } as never,
				}),
			},
			repositories: { Memos, Readers, Deliveries },
			entities: { Memo, Delivery },
			provider: inMemoryProvider(),
			services: {
				retrieval: retrievalSearch(),
				embedder: () => fakeEmbedder(),
				vectorStore: () => store,
			},
			delivery: { repository: Deliveries },
			// biome-ignore lint/suspicious/noExplicitAny: commands of any shape
		} as never) as any;
		const { call } = operationToolsOf(
			outputOf({ name: "Api", commands: [app.commands.Search] }).operations,
		);
		const add = async (title: string, userId: string) => {
			await app.commands.Content.run(
				"create",
				{ title },
				{ context: { userId } },
			);
			await app.deliveries.drain();
		};
		const titles = async (subject: string) =>
			(
				(await call(
					"search_memos",
					{ query: "note" },
					{
						principal: { subject, scopes: ["read"] },
					},
				)) as
					// biome-ignore lint/suspicious/noExplicitAny: the answer of the operation
					any
			).value.items
				.map((item: { entity: { title: string } }) => item.entity.title)
				.sort();
		return { add, titles, store };
	}

	test("gives each caller its own rows (#403)", async () => {
		const app = memos();
		await app.add("note of ana", "ana");
		await app.add("note of bia", "bia");
		expect(await app.titles("ana")).toEqual(["note of ana"]);
		expect(await app.titles("bia")).toEqual(["note of bia"]);
	});

	test("drops a row that changed hands while the index is behind (#403)", async () => {
		const app = memos();
		await app.add("note of ana", "ana");
		// the index says it is of bia, as it would had the row just left bia
		const [hit] = await app.store.search(
			(await fakeEmbedder().embed(["note"]))[0] as number[],
			{ limit: 1 },
		);
		await app.store.upsert([
			{
				id: hit?.id as string,
				vector: (await fakeEmbedder().embed(["note of ana"]))[0] as number[],
				metadata: { ...hit?.metadata, owner: "bia" },
			},
		]);
		expect(await app.titles("bia")).toEqual([]);
	});

	test("gives every row with owner: false, or a public access (#403)", async () => {
		for (const options of [
			{ owner: false as const },
			{ access: { public: true as const } },
		]) {
			const app = memos(options);
			await app.add("note of ana", "ana");
			await app.add("note of bia", "bia");
			expect(await app.titles("ana")).toHaveLength(2);
		}
	});
});
