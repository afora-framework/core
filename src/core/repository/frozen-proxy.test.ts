import { describe, expect, spyOn, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	RepositoryIsFrozen,
	RepositoryOf,
	repositoryOf,
	useCaseOf,
} from "../../index";
import {
	inspectRepository,
	providerOfRepository,
	repositoryDeclarationOf,
} from "./state";

class Project extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Project" },
) {}

const Projects = repositoryOf({
	entity: Project,
	actions: ["create", "findMany"],
});

function shop() {
	return applicationOf({
		name: "shop",
		entities: { Project },
		repositories: { Projects },
		provider: inMemoryProvider(),
	});
}

/** What `run` throws, or undefined. */
function thrownBy(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	return undefined;
}

type Details = { details: { member: string; repository: string } };

describe("a frozen repository is a Proxy that says why (#177)", () => {
	for (const [label, repository] of [
		["a declared repository", () => Projects as unknown as object],
		["a repository an application binds", () => shop().repositories.Projects],
	] as const) {
		test(`${label}: defineProperty throws RepositoryIsFrozen naming the member (#177)`, () => {
			const error = thrownBy(() =>
				Object.defineProperty(repository(), "findMany", { value: () => [] }),
			) as Details & { message: string };
			expect(error).toBeInstanceOf(RepositoryIsFrozen);
			expect(error.details.member).toBe("findMany");
			expect(error.details.repository).toBe("ProjectRepository");
			expect(error.message).toContain("spyProvider");
		});

		test(`${label}: Reflect.defineProperty throws too, it does not answer false (#177)`, () => {
			const error = thrownBy(() =>
				Reflect.defineProperty(repository(), "findMany", { value: () => [] }),
			);
			expect(error).toBeInstanceOf(RepositoryIsFrozen);
		});

		test(`${label}: assigning a method or a new property throws RepositoryIsFrozen (#177)`, () => {
			const target = repository() as Record<string, unknown>;
			const method = thrownBy(() => {
				target.findMany = () => [];
			}) as Details;
			expect(method).toBeInstanceOf(RepositoryIsFrozen);
			expect(method.details.member).toBe("findMany");
			const added = thrownBy(() => {
				target.extra = 1;
			}) as Details;
			expect(added).toBeInstanceOf(RepositoryIsFrozen);
			expect(added.details.member).toBe("extra");
		});

		// vitest and jest restore a failed spyOn by deleting the member from the
		// object: a throwing delete would fail every later restoreAllMocks.
		test(`${label}: deleting a member changes nothing, and does not throw (#177)`, async () => {
			const target = repository() as Record<string, unknown>;
			const before = target.findMany;
			expect(Reflect.deleteProperty(target, "findMany")).toBe(true);
			expect(delete target.findMany).toBe(true);
			expect(target.findMany).toBe(before);
			expect(
				await (target as unknown as typeof Projects).findMany(),
			).toBeArray();
		});

		test(`${label}: its methods still work and the member is untouched (#177)`, async () => {
			const target = repository() as typeof Projects;
			thrownBy(() => {
				(target as unknown as Record<string, unknown>).findMany = () => [];
			});
			const created = await target.create(new Project({ title: "a" }));
			expect(created.title).toBe("a");
			expect(await target.findMany()).toHaveLength(1);
		});
	}
});

describe("a Proxy keeps the identity of the repository (#177)", () => {
	test("a declared repository is one object, whichever way it is reached (#177)", () => {
		expect(Projects).toBe(Projects);
		const app = shop();
		expect(app.repositories.Projects).toBe(app.repositories.Projects);
		expect(app.repository(Projects)).toBe(app.repositories.Projects);
	});

	test("it is told apart as a repository, with its class and its declaration (#177)", () => {
		const app = shop();
		for (const repository of [Projects, app.repositories.Projects]) {
			expect(repository).toBeInstanceOf(RepositoryOf(repository as never));
			expect(inspectRepository(repository)?.actions).toEqual([
				"create",
				"findMany",
			]);
			expect(inspectRepository(repository)?.state).toBe(
				inspectRepository(Projects)?.state as object,
			);
			expect(repositoryDeclarationOf(repository)).toBe(
				repositoryDeclarationOf(Projects) as object,
			);
		}
		expect(RepositoryOf(Projects)).toBe(RepositoryOf(Projects));
	});

	test("the provider of a bound repository is the application's (#177)", () => {
		const provider = inMemoryProvider();
		const app = applicationOf({
			name: "shop",
			entities: { Project },
			repositories: { Projects },
			provider,
		});
		expect(providerOfRepository(app.repositories.Projects)).toBe(provider);
	});

	test("a use case, an override and app.with key on it as before (#177)", async () => {
		class Count extends useCaseOf({
			name: "CountProjects",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ count: ctx.integer })),
			dependencies: { projects: Projects },
		}) {
			override async execute() {
				return { count: (await this.dependencies.projects.findMany()).length };
			}
		}
		const app = applicationOf({
			name: "shop",
			entities: { Project },
			repositories: { Projects },
			useCases: { CountProjects: Count },
			provider: inMemoryProvider(),
		});
		await app.repositories.Projects.create(new Project({ title: "a" }));
		expect(await app.run(Count, {})).toEqual({ count: 1 });
		const faked = app.with({
			repositories: { Projects: { findMany: async () => [] } },
		});
		expect(await faked.run(Count, {})).toEqual({ count: 0 });
		expect(await app.run(Count, {})).toEqual({ count: 1 });
	});
});

describe("bun:test spyOn keeps its own message (#177)", () => {
	test("spyOn fails on a repository, never silently (#177)", () => {
		for (const repository of [Projects, shop().repositories.Projects]) {
			const error = thrownBy(() =>
				spyOn(repository as never, "findMany" as never),
			);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toContain("accessor");
		}
	});

	test("a failed spyOn leaves the real method in place (#177)", async () => {
		const { Projects: bound } = shop().repositories;
		thrownBy(() => spyOn(bound as never, "findMany" as never));
		await bound.create(new Project({ title: "kept" }));
		expect(await bound.findMany()).toHaveLength(1);
	});

	test("the repository has no has trap: `in` answers as the object does (#177)", () => {
		expect("findMany" in Projects).toBe(true);
		expect("missing" in Projects).toBe(false);
		expect(Object.getOwnPropertyDescriptor(Projects, "findMany")).toBe(
			undefined,
		);
	});
});
