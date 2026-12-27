import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	catalog,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

/* `searchable`, an index with `search` and the step that reads it (#662). */

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

type Json = Record<string, unknown>;

const signed = { context: { userId: "subject" } };
const PAGE = {
	total: "integer",
	excerpts: {
		fields: {
			id: "id",
			key: "string",
			text: "string",
			marks: { fields: { start: "integer", end: "integer" }, list: true },
		},
		list: true,
	},
};

/** Posts searched by the formula, and by a use case of its own. */
const blog = ({
	formula = {},
	args = [
		"$input.text",
		{ where: { ownerId: "$context.userId" }, limit: 5, excerpts: true },
	],
	response = PAGE,
	...repository
}: {
	formula?: Json;
	args?: unknown;
	response?: Json;
	[key: string]: unknown;
} = {}): Spec =>
	({
		version: 1,
		name: "blog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Post: {
				fields: {
					title: "string",
					body: "string?",
					votes: "integer?",
					secret: "string?",
				},
				sensitive: ["secret"],
				formulas: [
					"ownable",
					{
						use: "searchable",
						keys: ["title", "body"],
						language: "portuguese",
						excerpts: true,
						...formula,
					},
				],
			},
		},
		repositories: {
			Posts: {
				entity: "Post",
				actions: ["search", "create", "findById"],
				...repository,
			},
		},
		useCases: {
			Mine: {
				input: { fields: { text: "string", votes: "integer?" } },
				response: { fields: response },
				context: { fields: { userId: "id" } },
				access: signed,
				dependencies: { posts: "Posts" },
				implementation: {
					steps: [
						{ find: "posts.search", args, as: "page" },
						{ return: { total: "$page.total", excerpts: "$page.excerpts" } },
					],
				},
			},
		},
		commands: {
			Blog: {
				context: { fields: { userId: "id" } },
				useCases: { mine: "Mine" },
				resources: {
					Posts: {
						path: "/posts",
						actions: ["create", "get"],
						access: {
							create: signed,
							get: { public: true },
							search: { public: true },
						},
					},
				},
			},
		},
	}) as unknown as Spec;

const problems = (spec: Spec) =>
	validateSpec(spec).map(
		({ message, path }) => `${path.join(".")}: ${message}`,
	);

test("the formula, its index and a step that searches are valid, and in the schema (#662)", () => {
	expect(problems(blog())).toEqual([]);
	expect(Value.Check(specSchema, blog())).toBe(true);
	const written = blog({
		indexes: { other: { where: [], search: ["title"], language: "english" } },
	});
	expect(Value.Check(specSchema, written)).toBe(true);
});

test("the project it generates checks, runs and gives the spec back (#662)", async () => {
	const files = generate(blog());
	const dir = await makeProject(files);
	projects.push(dir);
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
	const { App } = await import(join(dir, "src/domain/index.ts"));
	const { Blog } = App.commands;
	const [ana, bia] = [
		"0193b3a0-0000-7000-8000-000000000001",
		"0193b3a0-0000-7000-8000-000000000002",
	];
	const add = (userId: string, title: string) =>
		Blog.run("create", { title }, { context: { userId } });
	await add(ana, "Pão de queijo");
	await add(bia, "O pão da Bia");
	expect(
		(await Blog.run("search", { q: "PAO" }, { context: { userId: ana } }))
			.total,
	).toBe(2);
	const { excerpts } = await Blog.run(
		"search",
		{ q: "queijo" },
		{ context: { userId: bia } },
	);
	expect(excerpts).toMatchObject([
		{ key: "title", text: "Pão de queijo", marks: [{ start: 7, end: 13 }] },
	]);
	const mine = await Blog.run(
		"mine",
		{ text: "pao" },
		{ context: { userId: bia } },
	);
	expect(mine).toMatchObject({
		total: 1,
		excerpts: [{ text: "O pão da Bia" }],
	});
	expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(blog()));
	expect(generate(extractSpec(App))).toEqual(files);
}, 60_000);

test("an index written in the repository is extracted back (#662)", async () => {
	const spec = blog() as unknown as {
		entities: { Post: Json };
		repositories: { Posts: Json };
		commands: { Blog: { resources: { Posts: { access: Json } } } };
	};
	spec.entities.Post.formulas = ["ownable"];
	spec.repositories.Posts.indexes = {
		words: { where: [], search: ["title", "body"], language: "english" },
	};
	delete spec.commands.Blog.resources.Posts.access.search;
	const given = spec as unknown as Spec;
	expect(problems(given)).toEqual([]);
	const files = generate(given);
	const dir = await makeProject(files);
	projects.push(dir);
	const { App } = await import(join(dir, "src/domain/index.ts"));
	expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(given));
}, 60_000);

describe("what a search is told when the spec is checked (#662)", () => {
	const index = (value: Json) => ({ indexes: { other: value } });
	test.each<[string, Parameters<typeof blog>[0], string]>([
		["a sensitive key", { formula: { keys: ["secret"] } }, "sensitive"],
		["a number", { formula: { keys: ["votes"] } }, "votes"],
		["a key of none", { formula: { keys: ["nope"] } }, "nope"],
		["a language", { formula: { language: "klingon" } }, "language"],
		[
			"two indexes",
			index({ where: [], search: ["title"] }),
			'gives "Posts" the index "words"',
		],
		[
			"a where",
			index({ where: ["title"], search: ["body"] }),
			"a search takes any where",
		],
		[
			"a sensitive key of an index",
			index({ where: [], search: ["secret"] }),
			'"secret" is sensitive',
		],
		["no text", { args: [] }, "takes the text to search for"],
		["a number to look for", { args: [3] }, "takes a text to search for"],
		["a number of the input", { args: ["$input.votes"] }, "args.0"],
		["a long text", { args: ["a".repeat(201)] }, "at most 200 characters"],
		[
			"an option",
			{ args: ["$input.text", { orderBy: [] }] },
			'"orderBy" is not a query option of "search"',
		],
		[
			"a key of where",
			{ args: ["$input.text", { where: { nope: 1 } }] },
			'args.1.where.nope: "nope" is not a key',
		],
		["a response", { response: { ...PAGE, total: "string" } }, "total"],
	])("%s", (_, change, message) => {
		expect(problems(blog(change)).join("\n")).toContain(message);
	});

	test("two indexes with search in one repository", () => {
		const spec = blog({
			indexes: {
				one: { where: [], search: ["title"] },
				two: { where: [], search: ["body"] },
			},
		}) as unknown as { entities: { Post: Json } };
		spec.entities.Post.formulas = ["ownable"];
		expect(problems(spec as unknown as Spec).join("\n")).toContain(
			"one at most: put their keys in one",
		);
	});

	test("the action without an index", () => {
		const spec = blog() as unknown as { entities: { Post: Json } };
		spec.entities.Post.formulas = ["ownable"];
		expect(problems(spec as unknown as Spec).join("\n")).toContain(
			'needs an index with "search"',
		);
	});
});

test("the catalog names the action and the formula (#662)", () => {
	const text = JSON.stringify(catalog());
	expect(text).toContain('"action":"search"');
	expect(text).toContain('"searchable"');
});
