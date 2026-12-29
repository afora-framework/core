import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	UseCaseUnavailable,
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

const projects = () =>
	repositoryOf({
		entity: Project,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});

async function setup() {
	const Projects = projects();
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
	test("an empty text clears an optional key, whatever its rules (#357)", async () => {
		for (const blank of ["", null]) {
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

	test("a blank text is a value, as in the change step without trim (#357)", async () => {
		const run = await setup();
		expect((await run({ tagline: "   " })).tagline).toBe("   ");
		const error = await run({ site: "   " }).catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseInput");
	});

	test("a narrowed field of the input keeps its narrowing (#357)", () => {
		const Update = StdUseCases.context.update(projects(), { clear: "empty" });
		const tagline = (
			Update.blueprint.properties as unknown as Record<
				string,
				{ with(options: object): { safeParse(value: unknown): object } }
			>
		).tagline as {
			with(options: object): { safeParse(value: unknown): object };
		};
		const narrowed = tagline.with({ max: 2 });
		expect(narrowed.safeParse("abcdef")).toHaveProperty("issues");
		expect(narrowed.safeParse("")).toEqual({ value: null });
		expect(narrowed.safeParse("ab")).toEqual({ value: "ab" });
	});

	test("with no key it can reach it is refused when declared (#357)", () => {
		class Tag extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.string(),
				words: ctx.list.optional.string,
			})),
			{ change: ["name", "words"] },
		) {}
		const Tags = repositoryOf({
			entity: Tag,
			provider: inMemoryProvider(),
			actions: ["findById", "update"],
		});
		expect(() => StdUseCases.context.update(Tags, { clear: "empty" })).toThrow(
			UseCaseUnavailable,
		);
		expect(() => StdUseCases.context.update(Tags)).not.toThrow();
	});

	test("a required key keeps its own rules for an empty text (#357)", async () => {
		const run = await setup();
		expect((await run({ name: "" })).name).toBe("");
		const error = await run({ name: null }).catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseInput");
	});
});
