// #177: what `jest.spyOn` gives on a repository. It runs under jest, not
// `bun test` (the name has no `.test.`): add `jest`, `@jest/globals` and a
// TypeScript transform (`ts-jest` or `@swc/jest`) to this package.json and a
// script that runs `*.jest.ts`. The expected result is afora's exception, not
// the engine's `TypeError: Cannot redefine property`.
import { describe, expect, jest, test } from "@jest/globals";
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

describe("jest.spyOn on a frozen repository (#177)", () => {
	for (const [label, repository] of [
		["declared", Projects],
		["bound by an application", app.repositories.Projects],
	] as const) {
		test(`${label}: throws RepositoryIsFrozen, not a TypeError of the engine (#177)`, () => {
			let error: unknown;
			try {
				jest.spyOn(repository as never, "findMany" as never);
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
			jest.spyOn(app.repositories.Projects as never, "findMany" as never);
		} catch {}
		await app.repositories.Projects.create(new Project({ title: "a" }));
		expect(await app.repositories.Projects.findMany()).toHaveLength(1);
	});
});
