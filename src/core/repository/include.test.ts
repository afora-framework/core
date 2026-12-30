import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	RepositoryOf,
	repositoryOf,
	useCaseOf,
	viewOf,
	wrapProvider,
} from "../../index";

class Project extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
class Language extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		code: ctx.string,
		token: ctx.string,
		endsAt: ctx.optional.dateTime,
	})),
	{ sensitive: ["token"], expires: { at: "endsAt" } },
) {}
class Link extends entityOf(
	blueprintOf((ctx) => ({ fromId: ctx.string, toId: ctx.string })),
) {}
class Page extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, tenant: ctx.string })),
) {}

/** Projects with their languages, links and pages, over one provider that notes what it is asked. */
function setup(
	settings: {
		readonly scans?: "allow" | "reject";
		readonly indexes?: {
			readonly byProject: { readonly where: ["projectId"] };
		};
	} = {},
) {
	const calls: string[] = [];
	const memory = inMemoryProvider();
	const provider = wrapProvider(memory, {
		around: ({ operation, context }, next) => {
			calls.push(`${context.name}.${operation}`);
			return next();
		},
	});
	const Projects = repositoryOf({
		entity: Project,
		provider,
		actions: [
			"create",
			"findById",
			"findManyByName",
			"findMany",
			"findPage",
			"findCursor",
			"delete",
		],
	});
	const onDelete = "cascade" as const;
	const Languages = repositoryOf({
		entity: Language,
		provider,
		deletion: "soft",
		actions: ["create", "findMany", "delete"],
		parents: { projectId: { repository: Projects, onDelete } },
		...settings,
	});
	const Links = repositoryOf({
		entity: Link,
		provider,
		actions: ["create"],
		parents: {
			fromId: { repository: Projects, onDelete },
			toId: { repository: Projects, onDelete },
		},
	});
	const Pages = repositoryOf({
		entity: Page,
		provider,
		actions: ["create"],
		parents: { projectId: { repository: Projects, onDelete } },
		scope: { key: "tenant", context: "tenant" },
	});
	const seed = async () => {
		const a = await Projects.create({ name: "a" });
		const b = await Projects.create({ name: "b" });
		const c = await Projects.create({ name: "c" });
		for (const [project, codes] of [
			[a, ["pt", "en", "fr"]],
			[b, ["de", "ar"]],
		] as const) {
			for (const code of codes) {
				await Languages.create({ projectId: project.id, code, token: "t" });
			}
		}
		calls.length = 0;
		return { a, b, c };
	};
	return { calls, Projects, Languages, Links, Pages, seed };
}

const codes = (list: readonly Language[]) => list.map(({ code }) => code);

describe("include", () => {
	test("gives { entity, children } of one entity, in one query (#355)", async () => {
		const { Projects, Languages, seed, calls } = setup();
		const { a } = await seed();
		const found = await Projects.findById(a.id, {
			include: {
				languages: { repository: Languages, orderBy: [{ key: "code" }] },
			},
		});
		const code: string | undefined = found?.languages[0]?.code;
		expect(code).toBe("en");
		expect(found?.entity).toBeInstanceOf(Project);
		expect(found?.entity.name).toBe("a");
		expect(Object.keys(found ?? {})).toEqual(["entity", "languages"]);
		expect(codes(found?.languages ?? [])).toEqual(["en", "fr", "pt"]);
		expect(calls).toEqual([
			"ProjectRepository.findOne",
			"LanguageRepository.findMany",
		]);
	});

	test("one query per include, whatever the number of parents (#355)", async () => {
		const { Projects, Languages, Links, seed, calls } = setup();
		const { a, b } = await seed();
		await Links.create({ fromId: a.id, toId: b.id });
		calls.length = 0;
		const found = await Projects.findMany(
			{ orderBy: [{ key: "name" }] },
			{
				include: {
					languages: { repository: Languages },
					total: { repository: Languages, count: true },
					incoming: { repository: Links, by: "toId", count: true },
				},
			},
		);
		const totals: number[] = found.map(({ total }) => total);
		expect(totals).toEqual([3, 2, 0]);
		expect(found.map(({ incoming }) => incoming)).toEqual([0, 1, 0]);
		expect(found.map(({ languages }) => languages.length)).toEqual([3, 2, 0]);
		expect(calls).toEqual([
			"ProjectRepository.findMany",
			"LanguageRepository.findMany",
			"LanguageRepository.findMany",
			"LinkRepository.findMany",
		]);
	});

	test("where, orderBy and limit are of each include, the limit per parent (#355)", async () => {
		const { Projects, Languages, seed } = setup();
		await seed();
		const read = async (limit?: number) =>
			(
				await Projects.findMany(
					{ orderBy: [{ key: "name" }] },
					{
						include: {
							languages: {
								repository: Languages,
								where: { code: { in: ["pt", "en", "de", "ar"] } },
								orderBy: [{ key: "code", direction: "desc" }],
								...(limit === undefined ? {} : { limit }),
							},
						},
					},
				)
			).map(({ languages }) => codes(languages));
		expect(await read()).toEqual([["pt", "en"], ["de", "ar"], []]);
		expect(await read(1)).toEqual([["pt"], ["de"], []]);
		expect(await read(0)).toEqual([[], [], []]);
	});

	test("in a findManyBy, a page and a cursor page (#355)", async () => {
		const { Projects, Languages, seed } = setup();
		await seed();
		const options = {
			include: { languages: { repository: Languages, count: true } },
		} as const;
		const [one] = await Projects.findManyByName("a", options);
		expect(one?.languages).toBe(3);
		const query = { orderBy: [{ key: "name" }], limit: 2 } as const;
		const page = await Projects.findPage(query, options);
		expect(page.total).toBe(3);
		expect(page.items.map(({ languages }) => languages)).toEqual([3, 2]);
		const cursor = await Projects.findCursor(query, options);
		const next: string | undefined = cursor.next;
		expect(next).toBeString();
		expect(cursor.items.map(({ entity }) => entity.name)).toEqual(["a", "b"]);
	});

	test("nothing found reads no children (#355)", async () => {
		const { Projects, Languages, seed, calls } = setup();
		await seed();
		const options = { include: { languages: { repository: Languages } } };
		expect(await Projects.findById("nope", options)).toBeUndefined();
		expect(await Projects.findManyByName("nope", options)).toEqual([]);
		expect(calls).not.toContain("LanguageRepository.findMany");
	});

	test("deleted and expired children are left out, sensitive keys stay masked (#355)", async () => {
		const { Projects, Languages, seed } = setup();
		const { a } = await seed();
		const [first] = await Languages.findMany({ where: { code: "pt" } });
		await Languages.delete(first as Language);
		await Languages.create({
			projectId: a.id,
			code: "old",
			token: "t",
			endsAt: "2020-01-01T00:00:00.000Z",
		});
		const found = await Projects.findById(a.id, {
			include: {
				languages: { repository: Languages, orderBy: [{ key: "code" }] },
				total: { repository: Languages, count: true },
			},
		});
		expect(codes(found?.languages ?? [])).toEqual(["en", "fr"]);
		expect(found?.total).toBe(2);
		const [json] = JSON.parse(JSON.stringify(found)).languages;
		expect(json).toMatchObject({ code: "en", token: "********" });
	});

	test("children of another tenant are never included (#355)", async () => {
		const { Projects, Pages, seed } = setup();
		const { a, b } = await seed();
		const context = blueprintOf((ctx) => ({ tenant: ctx.string }));
		class AddPage extends useCaseOf({
			name: "AddPage",
			blueprint: blueprintOf((ctx) => ({ projectId: ctx.string })),
			context,
			response: blueprintOf(() => ({})),
			dependencies: { pages: Pages },
		}) {
			override async execute() {
				const { projectId } = this.input;
				await this.dependencies.pages.create({ projectId });
				return {};
			}
		}
		class Count extends useCaseOf({
			name: "Count",
			blueprint: blueprintOf(() => ({})),
			context,
			response: blueprintOf((ctx) => ({
				listed: ctx.listOf(ctx.number),
				counted: ctx.listOf(ctx.number),
			})),
			dependencies: { projects: Projects, pages: Pages },
		}) {
			override async execute() {
				const { projects, pages } = this.dependencies;
				const found = await projects.findMany(
					{ orderBy: [{ key: "name" }] },
					{
						include: {
							pages: { repository: pages },
							total: { repository: pages, count: true },
						},
					},
				);
				return {
					listed: found.map(({ pages }) => pages.length),
					counted: found.map(({ total }) => total),
				};
			}
		}
		const add = (projectId: string, tenant: string) =>
			new AddPage({ projectId }, { context: { tenant } }).execute();
		await add(a.id, "x");
		await add(a.id, "y");
		await add(b.id, "y");
		const of = async (tenant: string) => ({
			...(await new Count({}, { context: { tenant } }).execute()),
		});
		expect(await of("x")).toEqual({ listed: [1, 0, 0], counted: [1, 0, 0] });
		expect(await of("y")).toEqual({ listed: [1, 1, 0], counted: [1, 1, 0] });
		// Outside a call there is no tenant to read for.
		expect(
			Projects.findById(a.id, { include: { pages: { repository: Pages } } }),
		).rejects.toMatchObject({ name: "RepositoryScopeRequired" });
	});

	test("the tenant of the children may be any of the parents (#355)", async () => {
		const { Projects, seed } = setup();
		const { a, b, c } = await seed();
		// Its scope is the key that holds the parent.
		const Members = repositoryOf({
			entity: Page,
			provider: inMemoryProvider(),
			actions: ["create"],
			parents: { projectId: { repository: Projects, onDelete: "cascade" } },
			scope: { key: "projectId", context: "projectId" },
		});
		class Show extends useCaseOf({
			name: "Show",
			blueprint: blueprintOf(() => ({})),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			response: blueprintOf((ctx) => ({
				listed: ctx.listOf(ctx.number),
				counted: ctx.listOf(ctx.number),
			})),
			dependencies: { projects: Projects, members: Members },
		}) {
			override async execute() {
				const { projects, members } = this.dependencies;
				await members.create({ tenant: "t" });
				await members.create({ tenant: "t" });
				const found = await projects.findMany(
					{ orderBy: [{ key: "name" }] },
					{
						include: {
							members: { repository: members, limit: 1 },
							total: { repository: members, count: true },
						},
					},
				);
				return {
					listed: found.map(({ members }) => members.length),
					counted: found.map(({ total }) => total),
				};
			}
		}
		const of = async (projectId: string) => ({
			...(await new Show({}, { context: { projectId } }).execute()),
		});
		expect(await of(a.id)).toEqual({ listed: [1, 0, 0], counted: [2, 0, 0] });
		expect(await of(b.id)).toEqual({ listed: [0, 1, 0], counted: [0, 2, 0] });
		expect(await of(c.id)).toEqual({ listed: [0, 0, 1], counted: [0, 0, 2] });
	});

	test("reads the children of the application, named by their declaration (#355)", async () => {
		const Projects = repositoryOf({
			entity: Project,
			actions: ["create", "findById"],
		});
		const Links = repositoryOf({
			entity: Link,
			actions: ["create"],
			parents: { fromId: { repository: Projects, onDelete: "cascade" } },
		});
		const app = applicationOf({
			name: "links",
			provider: inMemoryProvider(),
			entities: { Project, Link },
			repositories: { Projects, Links },
		});
		const { id } = await app.repositories.Projects.create({ name: "a" });
		await app.repositories.Links.create({ fromId: id, toId: "x" });
		for (const repository of [Links, app.repositories.Links]) {
			const found = await app.repositories.Projects.findById(id, {
				include: { links: { repository, count: true } },
			});
			expect(found?.links).toBe(1);
		}
	});

	test("the parent key serves an index, and scans: reject holds (#355)", async () => {
		const indexed = setup({
			scans: "reject",
			indexes: { byProject: { where: ["projectId"] } },
		});
		await indexed.seed();
		const read = ({ Projects, Languages }: typeof indexed) =>
			Projects.findMany(undefined, {
				include: { languages: { repository: Languages } },
			});
		expect(await read(indexed)).toHaveLength(3);
		const scanning = setup({ scans: "reject" });
		await scanning.seed();
		expect(read(scanning)).rejects.toThrow('"include" matches no index');
	});

	test("refuses what it cannot include, before it reads anything (#355)", async () => {
		const { Projects, Languages, Links, seed, calls } = setup();
		const { a } = await seed();
		const read = (include: unknown) =>
			Projects.findById(a.id, { include } as never);
		const refused: [unknown, string][] = [
			[{ entity: { repository: Languages } }, "that of the entity read"],
			[{ links: { repository: Links } }, '"fromId" and "toId"'],
			[{ links: { repository: Links, by: "id" } }, "by must be one of"],
			[{ self: { repository: Projects } }, "does not name ProjectRepository"],
			[{ languages: Languages }, "{ repository }"],
			[{ languages: { repository: {} } }, "made by repositoryOf"],
			[{ languages: { repository: Languages, offset: 1 } }, '"offset"'],
			[{ languages: { repository: Languages, count: false } }, "count"],
			[
				{ languages: { repository: Languages, count: true, limit: 1 } },
				"limit",
			],
			[{ languages: { repository: Languages, limit: -1 } }, "limit"],
			[
				{ languages: { repository: Languages, where: { projectId: "x" } } },
				'"projectId"',
			],
			[{ languages: { repository: Languages, where: { x: 1 } } }, '"x"'],
			["languages", "object of includes"],
		];
		for (const [include, reason] of refused) {
			const error = await read(include).catch((error) => error);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
			expect(error.message).toContain(reason);
		}
		expect(calls).toEqual([]);
	});

	test("a provider without capabilities.groups is refused (#355)", async () => {
		const memory = inMemoryProvider();
		const { groups: _groups, ...capabilities } = memory.capabilities;
		const Projects = repositoryOf({ entity: Project, actions: ["findById"] });
		const Links = repositoryOf({
			entity: Link,
			provider: { ...memory, capabilities },
			actions: ["create"],
			parents: { fromId: { repository: Projects, onDelete: "restrict" } },
		});
		const error = await Projects.findById("x", {
			include: { links: { repository: Links } },
		}).catch((error) => error);
		expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
		expect(error.message).toContain("capabilities.groups");
	});

	test("a class that extends the repository keeps its own reads (#355)", async () => {
		const { Projects, Languages, seed } = setup();
		const { a } = await seed();
		class Own extends RepositoryOf(Projects) {
			override async findMany() {
				return super.findMany({ limit: 1 });
			}
			withLanguages(id: string) {
				return super.findById(id, {
					include: { languages: { repository: Languages, count: true } },
				});
			}
		}
		const own = new Own();
		expect((await own.withLanguages(a.id))?.languages).toBe(3);
		expect(await own.findMany()).toHaveLength(1);
	});

	test("types: checked against the entity of each include (#355)", () => {
		const { Projects, Languages } = setup();
		void (() => [
			Projects.findById("x", {
				// @ts-expect-error a key the children do not have
				include: { all: { repository: Languages, where: { nope: 1 } } },
			}),
			// @ts-expect-error not a repository
			Projects.findById("x", { include: { all: { repository: 1 } } }),
		]);
	});
});

class Basket extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
class Line extends entityOf(
	blueprintOf((ctx) => ({
		basketId: ctx.string,
		tenant: ctx.string,
		price: ctx.money({ currency: ["BRL", "USD"] }),
		units: ctx.integer,
		note: ctx.optional.string,
		cost: ctx.integer,
		endsAt: ctx.optional.dateTime,
	})),
	{ name: "Line", sensitive: ["cost"], expires: { at: "endsAt" } },
) {}

const sums = {
	total: { sum: "price" },
	units: { sum: "units" },
	n: "count",
} as const;
const brl = (amount: number) => ({ amount, currency: "BRL" as const });

/** Three baskets with their lines, one of no line, over a provider that notes what it is asked. */
function baskets(memory = inMemoryProvider(), adds = true) {
	const calls: string[] = [];
	const provider = wrapProvider(memory, {
		around: ({ operation, context }, next) => {
			calls.push(`${context.name}.${operation}`);
			return next();
		},
	});
	const Baskets = repositoryOf({
		entity: Basket,
		provider,
		actions: ["create", "findById", "findMany"],
		scans: "allow",
	});
	const parents = {
		basketId: { repository: Baskets, onDelete: "cascade" },
	} as const;
	const settings = { entity: Line, provider, deletion: "soft" } as const;
	const Lines = repositoryOf({
		...settings,
		parents,
		actions: [
			"create",
			"delete",
			"findMany",
			...(adds ? (["aggregate"] as const) : []),
		],
		scope: { key: "tenant", context: "tenant" },
	});
	const Every = repositoryOf({ ...settings, actions: ["create", "delete"] });
	const line = (
		basketId: string,
		price: number,
		over: {
			readonly tenant?: string;
			readonly currency?: "BRL" | "USD";
			readonly units?: number;
			readonly endsAt?: string;
		} = {},
	) =>
		Every.create({
			basketId,
			tenant: over.tenant ?? "a",
			price: { amount: price, currency: over.currency ?? "BRL" },
			units: over.units ?? 1,
			cost: 7,
			...(over.endsAt === undefined ? {} : { endsAt: over.endsAt }),
		});
	const seed = async () => {
		const [one, two, none] = [
			await Baskets.create({ name: "one" }),
			await Baskets.create({ name: "two" }),
			await Baskets.create({ name: "none" }),
		];
		await line(one.id, 100, { units: 2 });
		await line(one.id, 50);
		await line(two.id, 10);
		calls.length = 0;
		return { one, two, none };
	};
	return { provider, calls, Baskets, Lines, Every, line, seed };
}

/** What `Baskets` gives of each basket, by name, with `include` of its lines. */
function readOf(
	{ Baskets, Lines }: ReturnType<typeof baskets>,
	include: object,
) {
	const items = itemsOf({ Baskets, Lines }, include);
	return async (tenant = "a") =>
		(await items(tenant)).map(({ entity, lines }) => [entity.name, lines]);
}

/** The same, as the read gives it. */
function itemsOf<Lines = Record<string, unknown>>(
	{ Baskets, Lines }: Pick<ReturnType<typeof baskets>, "Baskets" | "Lines">,
	include: object,
) {
	class Read extends useCaseOf({
		name: "Read",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
		context: blueprintOf((ctx) => ({ tenant: ctx.string })),
		dependencies: { baskets: Baskets, lines: Lines },
	}) {
		static found: unknown;
		override async execute() {
			Read.found = await this.dependencies.baskets.findMany(
				{ orderBy: [{ key: "name" }] },
				{
					include: {
						lines: { repository: this.dependencies.lines, ...include },
					},
				},
			);
			return {};
		}
	}
	return async (tenant = "a") => {
		await Read.run({}, { context: { tenant } });
		return Read.found as { entity: Basket; lines: Lines }[];
	};
}

describe("an include with give", () => {
	test("an include gives sums by parent in one query (#663)", async () => {
		const set = baskets();
		await set.seed();
		expect(await readOf(set, { give: sums })()).toEqual([
			["none", { n: 0 }],
			["one", { total: brl(150), units: 3, n: 2 }],
			["two", { total: brl(10), units: 1, n: 1 }],
		]);
		expect(set.calls).toEqual([
			"BasketRepository.findMany",
			"LineRepository.aggregate",
		]);
		// One parent is asked the same way.
		const { Baskets, provider } = baskets();
		const basket = await Baskets.create({ name: "x" });
		const Unscoped = repositoryOf({
			entity: Line,
			provider,
			actions: ["aggregate"],
			parents: { basketId: { repository: Baskets, onDelete: "cascade" } },
		});
		const found = await Baskets.findById(basket.id, {
			include: { lines: { repository: Unscoped, give: sums } },
		});
		const n: number | undefined = found?.lines.n;
		const total: number | undefined = found?.lines.total?.amount;
		expect([n, total, found?.lines]).toEqual([0, undefined, { n: 0 }]);
		const refused = () =>
			Baskets.findById(basket.id, {
				// @ts-expect-error: a key the lines do not have.
				include: {
					lines: { repository: Unscoped, give: { n: { sum: "nothing" } } },
				},
			});
		await expect(refused()).rejects.toThrow(InvalidRepositoryQuery);
	});

	test("another tenant and deleted children never count (#663)", async () => {
		const set = baskets();
		const { one } = await set.seed();
		// Under the same parent id: another tenant, a deleted line and an expired one.
		await set.line(one.id, 9000, { tenant: "b" });
		const gone = await set.line(one.id, 700);
		await set.Every.delete(gone.id);
		await set.line(one.id, 300, { endsAt: "2020-01-01T00:00:00Z" });
		const read = readOf(set, { give: sums });
		expect((await read())[1]).toEqual([
			"one",
			{ total: brl(150), units: 3, n: 2 },
		]);
		expect((await read("b"))[1]).toEqual([
			"one",
			{ total: brl(9000), units: 1, n: 1 },
		]);
	});

	test("a sensitive key and two currencies are refused (#663)", async () => {
		const set = baskets();
		const { one } = await set.seed();
		for (const [give, why] of [
			[{ most: { max: "cost" } }, '"cost", which is sensitive'],
			[{ n: { countDistinct: "cost" } }, '"cost", which is sensitive'],
			[{ total: { sum: "cost" } }, '"cost", which is sensitive'],
			[{}, '"give" must be'],
			[{ n: { sum: "note" } }, "holds no number"],
		] as const) {
			await expect(readOf(set, { give })()).rejects.toThrow(why);
		}
		for (const over of [{ count: true }, { limit: 1 }, { orderBy: [] }]) {
			await expect(readOf(set, { give: sums, ...over })()).rejects.toThrow(
				"give takes neither count, orderBy nor limit",
			);
		}
		expect(set.calls).toEqual([]);
		await set.line(one.id, 1, { currency: "USD" });
		await expect(readOf(set, { give: sums })()).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		// Its where can leave one currency.
		const reais = readOf(set, {
			where: { units: { gte: 2 } },
			give: sums,
		});
		expect((await reais())[1]).toEqual([
			"one",
			{ total: brl(100), units: 2, n: 1 },
		]);
	});

	test("two parents in different currencies are each given (#663)", async () => {
		const set = baskets();
		const { none } = await set.seed();
		await set.line(none.id, 5, { currency: "USD" });
		expect(
			(await readOf(set, { give: { total: { sum: "price" } } })())[0],
		).toEqual(["none", { total: { amount: 5, currency: "USD" } }]);
	});

	test("a provider without aggregates is refused (#663)", async () => {
		const memory = inMemoryProvider();
		const { aggregates: _aggregates, ...capabilities } = memory.capabilities;
		// A repository that declares the action is refused before this.
		const set = baskets({ ...memory, capabilities } as never, false);
		await expect(readOf(set, { give: sums })()).rejects.toThrow(
			"capabilities.aggregates",
		);
	});

	test("a step gives it (#663)", async () => {
		const set = baskets();
		const { one } = await set.seed();
		const Missing = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "Missing",
			message: "missing",
		});
		const Total = blueprintOf((ctx) => ({
			n: ctx.integer,
			total: ctx.optionalOf(
				blueprintOf((money) => ({
					amount: money.integer,
					currency: money.string,
				})),
			),
		}));
		class Show extends useCaseOf({
			name: "Show",
			errors: [Missing],
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			context: blueprintOf((ctx) => ({ tenant: ctx.string })),
			response: blueprintOf(() => ({ lines: Total })),
			dependencies: { baskets: set.Baskets, lines: set.Lines },
			strictSteps: true,
			steps: [
				{
					find: "baskets.findById",
					args: ["$input.id"],
					include: {
						lines: { give: { n: "count", total: { sum: "price" } } },
					},
					as: "basket",
				},
				{ ensure: "exists", value: "$basket", error: Missing },
				{ return: { lines: "$basket.lines" } },
			],
		}) {}
		const shown = await Show.run({ id: one.id }, { context: { tenant: "a" } });
		expect(shown.lines).toEqual({ n: 2, total: brl(150) });

		class Named extends useCaseOf({
			name: "Named",
			errors: [Missing],
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			context: blueprintOf((ctx) => ({ tenant: ctx.string })),
			response: blueprintOf(() => ({
				lines: blueprintOf((ctx) => ({ literal: ctx.integer })),
			})),
			dependencies: { baskets: set.Baskets, lines: set.Lines },
			strictSteps: true,
			steps: [
				{
					find: "baskets.findById",
					args: ["$input.id"],
					// Names of give are data, whatever they read like.
					include: { lines: { give: { literal: "count" } } },
					as: "basket",
				},
				{ ensure: "exists", value: "$basket", error: Missing },
				{ return: { lines: "$basket.lines" } },
			],
		}) {}
		const named = await Named.run({ id: one.id }, { context: { tenant: "a" } });
		expect(named.lines).toEqual({ literal: 2 });
	});

	test("a view over a blueprint shows the aggregate of an include (#663)", async () => {
		const View = viewOf(
			blueprintOf((ctx) => ({
				entity: Basket,
				lines: blueprintOf((line) => ({
					units: line.optional.integer,
					n: line.integer,
				})),
			})),
			{ name: "$.entity.name", units: "$.lines.units", n: "$.lines.n" },
		);
		const set = baskets();
		await set.seed();
		const found = await itemsOf<{ units?: number; n: number }>(set, {
			give: { units: { sum: "units" }, n: "count" },
		})();
		expect(View.present(found)).toEqual([
			{ name: "none", n: 0 },
			{ name: "one", units: 3, n: 2 },
			{ name: "two", units: 1, n: 1 },
		] as never);
	});
});
