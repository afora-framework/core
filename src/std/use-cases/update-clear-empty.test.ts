import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";

class Project extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string(),
		tagline: ctx.optional.string,
		site: ctx.optional.url,
		stars: ctx.optional.integer,
	})),
	{ change: ["name", "tagline", "site", "stars"] },
) {}

async function setup() {
	const Projects = repositoryOf({
		entity: Project,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	const { id } = await Projects.create({
		name: "One",
		tagline: "First",
		site: "https://example.com",
		stars: 3,
	});
	const Update = StdUseCases.context.update(Projects, {
		clear: "empty",
		as: "project",
	});
	return async (input: object) =>
		(await new Update({ id, ...input } as never).execute()).project as Project;
}

describe('the standard update with clear: "empty"', () => {
	test("an empty or blank text clears an optional key, whatever its rules (#357)", async () => {
		for (const blank of ["", "   ", null]) {
			const run = await setup();
			const project = await run({ tagline: blank, site: blank, stars: blank });
			expect(project.toJSON()).not.toHaveProperty("tagline");
			expect(project.toJSON()).not.toHaveProperty("site");
			expect(project.toJSON()).not.toHaveProperty("stars");
		}
	});

	test("an absent key keeps, a value sets, and other texts are refused as before (#357)", async () => {
		const run = await setup();
		const project = await run({ tagline: " New " });
		expect(project.tagline).toBe(" New ");
		expect(project.site).toBe("https://example.com");
		const error = await run({ site: "nope" }).catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseInput");
	});

	test("a required key keeps its own rules for an empty text (#357)", async () => {
		const run = await setup();
		expect((await run({ name: "" })).name).toBe("");
		const error = await run({ name: null }).catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseInput");
	});
});
