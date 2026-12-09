// #177: what `vi.spyOn` gives on a repository. It runs under vitest, not
// `bun test` (the name has no `.test.`): add `vitest` to this package.json and
// a script `"test:vitest": "vitest run --config vitest.config.ts"` that
// includes `*.vitest.ts`. The expected result is afora's exception, not the
// engine's `TypeError: Cannot redefine property`.
import { describe, expect, test, vi } from "vitest";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	RepositoryIsFrozen,
	repositoryOf,
} from "../../src/index.ts";

class Project extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Project" },
) {}
const Projects = repositoryOf({
	entity: Project,
	actions: ["create", "findMany"],
});
const app = applicationOf({
	name: "shop",
	entities: { Project },
	repositories: { Projects },
	provider: inMemoryProvider(),
});

describe("vi.spyOn on a frozen repository (#177)", () => {
	for (const [label, repository] of [
		["declared", Projects],
		["bound by an application", app.repositories.Projects],
	] as const) {
		test(`${label}: throws RepositoryIsFrozen, not a TypeError of the engine (#177)`, () => {
			let error: unknown;
			try {
				vi.spyOn(repository as never, "findMany" as never);
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(RepositoryIsFrozen);
			expect((error as { details: { member: string } }).details.member).toBe(
				"findMany",
			);
			expect((error as Error).message).toContain("spyProvider");
		});
	}

	test("the repository keeps working after the failed spy (#177)", async () => {
		try {
			vi.spyOn(app.repositories.Projects as never, "findMany" as never);
		} catch {}
		await app.repositories.Projects.create(new Project({ title: "a" }));
		expect(await app.repositories.Projects.findMany()).toHaveLength(1);
	});
});
