import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	RepositoryOf,
	repositoryOf,
	useCaseOf,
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
