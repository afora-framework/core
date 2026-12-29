import { afterAll, describe, expect, test } from "bun:test";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** What `tsc` says of what `spec` generates. */
const compiled = async (spec: Spec): Promise<string> => {
	const dir = await makeProject(generate(spec));
	projects.push(dir);
	return (await run(dir, "bunx", "tsc", "--noEmit", "-p", dir)).output;
};

const posts = (response: object, returned: object): Spec =>
	({
		version: 1,
		name: "blog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: { Post: { fields: { title: "text" }, change: ["title"] } },
		repositories: { Posts: { entity: "Post", actions: ["findPage"] } },
		useCases: {
			List: {
				input: { fields: {} },
				response: { fields: response },
				dependencies: { posts: "Posts" },
				implementation: {
					steps: [
						{
							find: "posts.findPage",
							args: [{ limit: 5, offset: 0 }],
							as: "page",
						},
						{ return: returned },
					],
				},
			},
		},
		commands: { Blog: { useCases: { list: "List" } } },
	}) as unknown as Spec;

describe("findings of the betas in afora.json", () => {
	test("the items of a page are answered in a list field", async () => {
		const spec = posts(
			{ posts: "Post[]", all: { fields: { posts: "Post[]" } } },
			{ posts: "$page.items", all: { posts: "$page.items" } },
		);
		expect(validateSpec(spec)).toEqual([]);
		expect(await compiled(spec)).toBe("");
	}, 120_000);

	test("a key that a formula keeps closed is refused in change", () => {
		for (const declared of ["formulas", "plugins"]) {
			const spec = {
				version: 1,
				name: "blog",
				output: { dir: "src/domain" },
				provider: "inMemory",
				entities: {
					Post: {
						fields: { title: "text" },
						change: ["title", "publishedAt"],
						[declared]: ["publishable"],
					},
				},
				repositories: {
					Posts: { entity: "Post", actions: ["findById"] },
				},
			} as unknown as Spec;
			expect(validateSpec(spec)).toEqual([
				expect.objectContaining({
					code: "invalid_change_key",
					path: ["entities", "Post", "change", 1],
					message: expect.stringContaining('"publishable"'),
				}),
			]);
		}
	});
});
