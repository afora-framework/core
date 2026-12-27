import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	providerFrom,
	providersOf,
	repositoryOf,
	useCaseOf,
} from "../../../index";
import { spyProvider } from "../../../testing";
import { InvalidCredentials, invalidStep, RUNNERS } from "./steps.fixtures";

class Project extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
class Language extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, code: ctx.string })),
) {}

const Input = blueprintOf((ctx) => ({ id: ctx.string, most: ctx.integer }));
const Response = blueprintOf((ctx) => ({
	name: ctx.string,
	languages: ctx.listOf(Language),
}));

/** A provider that cannot read by group. */
function ungrouped() {
	const memory = inMemoryProvider();
	const { groups: _groups, ...capabilities } = memory.capabilities;
	return { ...memory, capabilities };
}

function repositories(provider?: ReturnType<typeof ungrouped>) {
	const Projects = repositoryOf({
		entity: Project,
		actions: ["findById", "findMany", "count", "create"],
		...(provider ? { provider } : {}),
	});
	const Languages = repositoryOf({
		entity: Language,
		actions: ["findMany", "create"],
		parents: { projectId: { repository: Projects, onDelete: "cascade" } },
		...(provider ? { provider } : {}),
	});
	return { projects: Projects, languages: Languages };
}

async function seed({ projects, languages }: ReturnType<typeof repositories>) {
	const project = await projects.create({ name: "site" });
	for (const code of ["pt", "en", "fr"]) {
		await languages.create({ projectId: project.id, code });
	}
	return project;
}

describe.each(RUNNERS)("find with include, on %s", (_, { useCaseOf }) => {
	const showOf = (dependencies: ReturnType<typeof repositories>) =>
		class Show extends useCaseOf({
			name: "Show",
			blueprint: Input,
			response: Response,
			dependencies,
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{
					find: "projects.findById",
					args: ["$input.id"],
					include: {
						languages: { orderBy: [{ key: "code" }], limit: "$input.most" },
					},
					as: "project",
				},
				{ ensure: "exists", value: "$project", error: InvalidCredentials },
				{
					return: {
						name: "$project.entity.name",
						languages: "$project.languages",
					},
				},
			],
		}) {};

	test("binds { entity, <include> } (#355)", async () => {
		const dependencies = repositories();
		const { id } = await seed(dependencies);
		const Show = showOf(dependencies);
		const shown = await new Show({ id, most: 2 }).execute();
		expect(shown.name).toBe("site");
		expect(shown.languages.map(({ code }) => code)).toEqual(["en", "fr"]);
	});

	test("holds the parent with lock, beside its children (#355)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const found = repositories(spy as never);
		const project = await seed(found);
		class Held extends useCaseOf({
			name: "Held",
			blueprint: Input,
			response: Response,
			dependencies: found,
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{
					find: "projects.findById",
					args: ["$input.id"],
					include: { languages: { orderBy: [{ key: "code" }] } },
					lock: true,
					as: "project",
				},
				{ ensure: "exists", value: "$project", error: InvalidCredentials },
				{
					return: {
						name: "$project.entity.name",
						languages: "$project.languages",
					},
				},
			],
		}) {}
		const input = { id: project.id, most: 1 };
		const App = commandOf({
			name: "App",
			transaction: true,
			useCases: { held: Held },
		});
		const { name, languages } = await App.run("held", input);
		expect([name, languages.map(({ code }) => code)]).toEqual([
			"site",
			["en", "fr", "pt"],
		]);
		expect(spy.calls("Project", "findOne")[0]?.args[0]).toMatchObject({
			lock: true,
		});
		// Without a transaction nothing would be held.
		await expect(new Held(input).execute()).rejects.toMatchObject({
			name: "InvalidRepositoryQuery",
		});
	});

	test("counts, for each item of a list (#355)", async () => {
		const dependencies = repositories();
		await seed(dependencies);
		await dependencies.projects.create({ name: "empty" });
		class Counts extends useCaseOf({
			name: "Counts",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({
				empty: ctx.integer,
				site: ctx.integer,
			})),
			dependencies,
			strictSteps: true,
			steps: [
				{
					find: "projects.findMany",
					args: [{ orderBy: [{ key: "name" }] }],
					include: { languages: { count: true } },
					as: "found",
				},
				{
					return: { empty: "$found.0.languages", site: "$found.1.languages" },
				},
			],
		}) {}
		expect(await new Counts({}).execute()).toEqual({ empty: 0, site: 3 });
	});

	test("a fake of the read gives the include, and one that does not is told (#355)", async () => {
		const dependencies = repositories();
		const Show = showOf(dependencies);
		const entity = new Project({ name: "fake" });
		const input = { id: "x", most: 1 };
		const given = await new Show(input).execute({
			projects: { findById: async () => ({ entity, languages: [] }) as never },
		});
		expect(given.name).toBe("fake");
		expect(
			new Show(input).execute({ projects: { findById: async () => entity } }),
		).rejects.toThrow("without its include");
	});

	test("the children may come from another repository in the call (#355)", async () => {
		const dependencies = repositories();
		const { id } = await seed(dependencies);
		const { languages } = repositories();
		await languages.create({ projectId: id, code: "zz" });
		const Show = showOf(dependencies);
		const shown = await new Show({ id, most: 5 }).execute({ languages });
		expect(shown.languages.map(({ code }) => code)).toEqual(["zz"]);
	});
});

describe("the declaration of an include", () => {
	const declare = (find: object, dependencies: object = repositories()) =>
		invalidStep(() =>
			useCaseOf({
				name: "Case",
				blueprint: Input,
				response: blueprintOf(() => ({})),
				dependencies,
				steps: [
					{ find: "projects.findById", args: ["$input.id"], ...find },
					{ return: {} },
				],
			} as never),
		);

	test("is checked, with where it is wrong (#355)", () => {
		const wrong: [object, object][] = [
			[{ include: {} }, { code: "invalid_include", pointer: "/include" }],
			[
				{ find: "projects.count", args: [], include: { languages: {} } },
				{ code: "invalid_include", pointer: "/include" },
			],
			[
				{ include: { nope: {} } },
				{ code: "unknown_dependency", pointer: "/include/nope" },
			],
			// A relation no `parents` declares.
			[
				{ include: { projects: {} } },
				{ code: "invalid_include", pointer: "/include/projects" },
			],
			[
				{ include: { languages: { count: true, limit: 1 } } },
				{ code: "invalid_include", pointer: "/include/languages" },
			],
			[
				{ include: { languages: { where: { nope: "$input.id" } } } },
				{ code: "invalid_include", pointer: "/include/languages" },
			],
			[
				{ include: { languages: { limit: "$input.nope" } } },
				{ code: "unknown_key" },
			],
		];
		for (const [step, expected] of wrong) {
			expect(declare(step)).toMatchObject(expected);
		}
		expect(declare({ include: { projects: {} } }).reason).toContain(
			"does not name ProjectRepository in its parents",
		);
	});

	test("refuses a provider without capabilities.groups (#355)", () => {
		const found = declare(
			{ include: { languages: {} } },
			repositories(ungrouped()),
		);
		expect(found.code).toBe("invalid_include");
		expect(found.reason).toContain("capabilities.groups");
	});

	/** An application of a use case with an include, over `provider`. */
	const appOf = (settings: object) => {
		const { projects, languages } = repositories();
		class Show extends useCaseOf({
			name: "Show",
			blueprint: Input,
			response: blueprintOf((ctx) => ({ name: ctx.string })),
			dependencies: { projects, languages },
			steps: [
				{
					find: "projects.findById",
					args: ["$input.id"],
					include: { languages: { count: true } },
					as: "project",
				},
				{ return: { name: "$project.entity.name" } },
			],
		}) {}
		return applicationOf({
			name: "site",
			entities: { Project, Language },
			repositories: { Projects: projects, Languages: languages },
			useCases: { Show },
			...settings,
		} as never) as unknown as {
			start(): Promise<void>;
			describe(): {
				useCases: {
					Show: {
						dependencies: unknown;
						implementation: { steps: Record<string, unknown>[] };
					};
				};
			};
		};
	};

	test("the provider of the application is checked, when given and on start (#355)", async () => {
		expect(() => appOf({ provider: ungrouped() })).toThrow(
			"capabilities.groups",
		);
		const Providers = providersOf({
			main: providerFrom(() => ungrouped()),
		});
		const app = appOf({ providers: Providers, provider: Providers.main });
		await expect(app.start()).rejects.toThrow("capabilities.groups");
	});

	test("describe() has the include and its dependency (#355)", () => {
		const { Show } = appOf({ provider: inMemoryProvider() }).describe()
			.useCases;
		expect(Show.implementation.steps[0]?.include).toEqual({
			languages: { count: true },
		});
		expect(JSON.stringify(Show.dependencies)).toContain('"Languages"');
	});
});
