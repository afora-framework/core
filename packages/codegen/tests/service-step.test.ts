import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type ServiceCatalogEntry,
	type Spec,
	specGraphOf,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

/** Posts whose edition is `steps`, over a search written by hand and a storage of the catalog. */
const blog = (
	steps: readonly unknown[],
	dependencies: object = { posts: "Posts" },
): Spec =>
	({
		version: 1,
		name: "blog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		services: {
			search: { import: "../services.ts#search" },
			files: { use: "memoryFiles" },
		},
		entities: { Post: { fields: { title: "text" }, change: ["title"] } },
		repositories: {
			Posts: { entity: "Post", actions: ["findById", "create", "update"] },
		},
		exceptions: { Missing: { layer: "use-case", message: "Missing." } },
		useCases: {
			Edit: {
				input: { fields: { id: "string", title: "text" } },
				response: { fields: { position: "integer", file: "string" } },
				dependencies,
				errors: ["Missing"],
				implementation: { steps },
			},
		},
		commands: { Blog: { useCases: { edit: "Edit" } } },
	}) as unknown as Spec;

const services: readonly ServiceCatalogEntry[] = [
	{
		name: "memoryFiles",
		module: "../files",
		export: "memoryFiles",
		methods: { put: [2, 3], clear: 0 },
	},
];
const FILES = {
	"src/services.ts": `export const titles: string[] = [];
export const search = () => ({
	async index(post: { readonly title: string }) {
		titles.push(post.title);
		return { position: titles.length };
	},
});
`,
	"src/files.ts": `import { serviceFactoryOf } from "@afora/core/adapters";
export const memoryFiles = (options = {}) =>
	serviceFactoryOf({
		name: "memoryFiles",
		options,
		create: () => ({
			async put(key: string, body: string, _options?: { type: string }) {
				return \`\${key}:\${body}\`;
			},
			clear() {},
		}),
	});
`,
};

const read = [
	{ find: "posts.findById", args: ["$input.id"], as: "post" },
	{ ensure: "exists", value: "$post", error: "Missing" },
];
const steps = [
	...read,
	{ change: "$post", key: "title", value: "$input.title" },
	{ update: "posts", value: "$post", as: "saved" },
	{ service: "search.index", args: ["$saved"], as: "indexed" },
	{
		service: "files.put",
		args: ["$input.id", "$input.title"],
		as: "file",
		catch: { TypeError: "Missing" },
		retry: { times: 1, when: ["RangeError"] },
	},
	{ return: { position: "$indexed.position", file: "$file" } },
];
const done = { return: { position: 1, file: "f" } };
const issues = (
	list: readonly unknown[],
	dependencies?: object,
	options: object = { services },
) =>
	validateSpec(blog(list, dependencies), {}, options).map(
		({ code, path }) => `${code}@${path.slice(4).join("/")}`,
	);

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});
const project = async (spec: Spec) => {
	const dir = await makeProject(generate(spec, {}, { services }), FILES);
	projects.push(dir);
	return dir;
};

describe("the service step in afora.json", () => {
	test("it is generated, type-checked, run and extracted back (#356)", async () => {
		const spec = blog(steps);
		expect(validateSpec(spec, {}, { services })).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		const dir = await project(spec);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App, Post } = await import(join(dir, "src/domain/index.ts"));
		const { id } = await App.repositories.Posts.create(
			new Post({ title: "a" }),
		);
		const edit = (options?: object) =>
			App.useCases.Edit.run({ id, title: "b" }, options);
		expect(await edit()).toEqual({ position: 1, file: `${id}:b` });
		const search = { index: async () => ({ position: 7 }) };
		expect(await edit({ dependencies: { search } })).toMatchObject({
			position: 7,
		});
		const { titles } = await import(join(dir, "src/services.ts"));
		expect(titles).toEqual(["b"]);
		const extracted = extractSpec(App, {
			imports: { "services.search": "../services.ts#search" },
			services,
		});
		// With the dependencies on the services, which the spec left out.
		expect(normalizeSpec(extracted)).toEqual(
			normalizeSpec(
				blog(steps, { posts: "Posts", search: "search", files: "files" }),
			),
		);
	}, 120_000);

	test("the dependency on the service is derived, unless the name is taken (#356)", () => {
		const { derived } = deriveSpec(blog(steps));
		expect(derived).toEqual([
			{
				path: ["useCases", "Edit", "dependencies", "search"],
				value: "search",
				from: [["useCases", "Edit", "implementation", "steps", 4]],
			},
			{
				path: ["useCases", "Edit", "dependencies", "files"],
				value: "files",
				from: [["useCases", "Edit", "implementation", "steps", 5]],
			},
		]);
		const call = { service: "index.index", args: ["$input.id"] };
		expect(issues([call, done], { index: "search" })).toEqual([]);
		expect(
			issues([{ service: "search.index" }, done], { search: "Posts" }),
		).toEqual(["unknown_dependency@0/service"]);
		const nested = [{ cases: "$input.id", present: [{ service: "search.x" }] }];
		expect(deriveSpec(blog(nested)).derived).toMatchObject([
			{ value: "search" },
		]);
		const [reached] = [...specGraphOf(blog(steps)).values()].filter((node) =>
			JSON.stringify(node).includes("services.search"),
		);
		expect(reached).toBeDefined();
	});

	test("what is wrong in one is reported where it is (#356)", () => {
		expect(
			issues([
				{ service: "search" },
				{ service: "nope.index" },
				{ service: "posts.findById" },
				{ service: "search.constructor" },
				{ service: "search.$index" },
				{ service: "search.index", args: ["$nope"] },
				{ service: "search.index", input: {} },
				{ service: "search.index", catch: { TypeError: "Nope" } },
				done,
			]),
		).toEqual([
			"invalid_step@0/service",
			"unknown_dependency@1/service",
			"unknown_dependency@2/service",
			"invalid_step@3/service",
			"invalid_step@4/service",
			"unbound_reference@5/args/0",
			"invalid_step@6/input",
			"unknown_exception@7/catch/TypeError",
		]);
	});

	test("a method its catalog entry lacks, or another number of args, is reported at its step (#356)", () => {
		const wrong = [
			{ service: "files.push", args: ["a", "b"] },
			{ service: "files.put", args: ["a"] },
			{ service: "files.put" },
			{ service: "files.clear", args: ["a"] },
			{ cases: "$input.id", present: [{ service: "files.nope" }] },
			done,
		];
		expect(issues(wrong)).toEqual([
			"unknown_method@0/service",
			"invalid_args@1/args",
			"invalid_args@2",
			"invalid_args@3/args",
			"unknown_method@4/present/0/service",
		]);
		const right = [
			{ service: "files.clear" },
			{ service: "files.put", args: ["a", "b", { type: "t" }] },
			{ service: "files.put", args: "$input.id" },
			done,
		];
		expect(issues(right)).toEqual([]);
		// Without `methods` in the entry, only TypeScript knows them.
		const [{ methods: _, ...entry }] = services as [ServiceCatalogEntry];
		expect(issues(wrong, undefined, { services: [entry] })).toEqual([]);
	});

	test("the compiler checks the method and the args of a service written by hand (#356)", async () => {
		for (const [step, told] of [
			[{ service: "search.nope" }, `'"search.nope"' is not assignable`],
			[{ service: "search.index", args: ["$post", 1] }, "use-cases.ts"],
			[{ service: "search.index" }, "Property 'args' is missing"],
		] as const) {
			const dir = await project(blog([...read, step, done]));
			const { output } = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
			expect(output).toContain(told);
		}
	}, 120_000);

	test("the methods of an entry are counts by name (#356)", () => {
		const [entry] = services;
		for (const methods of [
			[],
			{ put: -1 },
			{ put: [3, 2] },
			{ "a b": 1 },
			{ $a: 1 },
		]) {
			const options = { services: [{ ...entry, methods }] } as object;
			expect(issues([done], undefined, options)).toEqual([
				"invalid_service_catalog@",
			]);
		}
	});

	const withMethods = (search: object, list: readonly unknown[]): Spec => {
		const spec = blog(list);
		return {
			...spec,
			services: { ...spec.services, search },
		} as unknown as Spec;
	};
	const told = (spec: Spec, extended = {}) =>
		validateSpec(spec, extended, { services }).map(
			({ code, path }) => `${code}@${path.join("/")}`,
		);
	const hand = {
		import: "../services.ts#search",
		methods: { index: 1, remove: [1, 2] },
	};
	const at = "useCases/Edit/implementation/steps";

	test("check reports an unknown method and arg count of a service of the project, at its step (#356)", () => {
		const wrong = [
			{ service: "search.push" },
			{ service: "search.index" },
			{ service: "search.remove", args: ["a", "b", "c"] },
			done,
		];
		const spec = withMethods(hand, wrong);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(told(spec)).toEqual([
			`unknown_method@${at}/0/service`,
			`invalid_args@${at}/1`,
			`invalid_args@${at}/2/args`,
		]);
		const messages = validateSpec(spec, {}, { services }).map(
			(each) => each.message,
		);
		// the list is what is wrong: the service may have the method
		expect(messages[0]).toBe(
			'"methods" of "search" lists no "push". It lists: index, remove.',
		);
		expect(messages[1]).toBe('"index" of "search" takes 1 argument(s), got 0.');
		const right = [
			{ service: "search.index", args: ["a"] },
			{ service: "search.remove", args: ["a", true] },
			done,
		];
		expect(told(withMethods(hand, right))).toEqual([]);
		const none = withMethods({ ...hand, methods: {} }, [
			{ service: "search.index" },
			done,
		]);
		expect(told(none)).toEqual([`unknown_method@${at}/0/service`]);
	});

	test("methods that are not counts by name are refused (#356)", () => {
		for (const methods of [[], null, { put: -1 }, { put: [3, 2] }, { $a: 1 }]) {
			const spec = withMethods({ ...hand, methods }, [done]);
			expect(told(spec)).toEqual(["invalid_service@services/search"]);
		}
	});

	test("an unknown key beside import is still refused (#356)", () => {
		for (const extra of [{ method: {} }, { methods: {}, options: {} }]) {
			const spec = withMethods({ import: hand.import, ...extra }, [done]);
			expect(told(spec)).toEqual(["invalid_import@services/search"]);
		}
	});

	test("methods is refused beside use (#356)", () => {
		const spec = withMethods({ use: "memoryFiles", methods: {} }, [done]);
		expect(told(spec)).toEqual(["unknown_key@services/search/methods"]);
		expect(Value.Check(specSchema, spec)).toBe(false);
	});

	test("an inherited service is checked too (#356)", () => {
		const parent = (search: object): Spec =>
			({ version: 1, name: "base", services: { search } }) as unknown as Spec;
		const { services: _, ...own } = blog([{ service: "search.push" }, done]);
		const child = (search?: object) =>
			({
				...own,
				extends: ["./base"],
				services: {
					files: { use: "memoryFiles" },
					...(search && { search }),
				},
			}) as unknown as Spec;
		const extended = (search: object) => ({
			"./base": { spec: parent(search) },
		});
		expect(told(child(), extended(hand))).toEqual([
			`unknown_method@${at}/0/service`,
		]);
		// a parent `use` adds no error to a child
		expect(told(child(), extended({ use: "memoryFiles" }))).toEqual([]);
		// the child's own declaration wins
		const redeclared = child({ import: "../services.ts#search" });
		expect(told(redeclared, extended(hand))).toEqual([]);
	});

	test("methods are generated, type-checked and extracted back (#356)", async () => {
		const spec = withMethods({ ...hand, methods: { index: 1 } }, steps);
		const code = generate(spec, {}, { services });
		const dir = await makeProject(code, FILES);
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(App.describe().services.search).toEqual({
			from: "blog",
			methods: { index: 1 },
		});
		const extracted = extractSpec(App, {
			imports: { "services.search": "../services.ts#search" },
			services,
		});
		expect(extracted.services?.search).toEqual({
			import: "../services.ts#search",
			methods: { index: 1 },
		});
		expect(normalizeSpec(extracted).services).toEqual(
			normalizeSpec(spec).services,
		);
		// a method the value lacks is told by the compiler, in the generated file
		const lacking = await project(
			withMethods({ ...hand, methods: { nope: 1 } }, [done]),
		);
		const { output } = await run(
			lacking,
			"bunx",
			"tsc",
			"--noEmit",
			"-p",
			lacking,
		);
		expect(output).toContain("nope");
	}, 120_000);

	test("a spec without methods generates the same code (#356)", () => {
		const text = JSON.stringify(generate(blog(steps), {}, { services }));
		expect(text).not.toContain("serviceWithMethodsOf");
		expect(text).toContain("services: { files: memoryFiles(), search },");
	});

	test("a child of a spec with a service generates the same code (#356)", () => {
		const { services: _, ...own } = blog([
			{ service: "search.index", args: ["$input.id"] },
			done,
		]);
		const child = {
			...own,
			extends: ["./base"],
			services: { files: { use: "memoryFiles" } },
		} as unknown as Spec;
		const of = (search: object) =>
			generate(
				child,
				{
					"./base": {
						spec: {
							version: 1,
							name: "base",
							services: { search },
						} as unknown as Spec,
					},
				},
				{ services },
			);
		expect(of(hand)).toEqual(of({ import: hand.import }));
	});
});
