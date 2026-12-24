import { afterAll, describe, expect, test } from "bun:test";
import { formulaPlanOf, StdFormulas } from "@afora/core/experimental";
import Schema from "typebox/schema";
import {
	catalog,
	compactSpec,
	deriveSpec,
	diagramOf,
	extractSpec,
	generate,
	normalizeSpec,
	type ResolvedSpec,
	type Spec,
	specGraphOf,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { scopeOf } from "../src/scope";
import { DeclarationBuilder } from "../src/validators/build";
import {
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

afterAll(cleanProjects);

const OPENAPI = {
	sink: "openapi",
	options: { info: { title: "Blog", version: "1.0.0" } },
};

/** A blog whose posts are published by a formula, with `more` over it. */
const blog = (more: Record<string, unknown> = {}): Spec =>
	({
		version: 1,
		name: "blog",
		entities: {
			Post: {
				fields: { title: "text", body: "text" },
				change: ["title"],
				formulas: ["publishable"],
			},
		},
		repositories: { Posts: { entity: "Post" } },
		commands: {
			Blog: {
				resources: {
					Posts: {
						path: "/posts",
						actions: ["create", "list"],
						access: { publish: { scopes: ["posts:publish"] } },
					},
				},
			},
		},
		outputs: { Api: { commands: ["Blog"], pipe: [OPENAPI] } },
		...more,
	}) as unknown as Spec;

const post = (settings: Record<string, unknown>) => ({
	Post: { fields: { title: "text", body: "text" }, ...settings },
});
const served = (
	Posts: unknown,
	useCases?: unknown,
	more: Record<string, unknown> = {},
) => ({
	commands: {
		Blog: { resources: { Posts }, ...(useCases ? { useCases } : {}) },
	},
	...more,
});
const issuesOf = (more: Record<string, unknown>) =>
	validateSpec(blog(more)).map(({ path, code }) => [path.join("."), code]);
const contentsOf = (spec: Spec, file: string) =>
	generate(spec).find(({ path }) => path.endsWith(file))?.contents ?? "";

describe("formulas in afora.json", () => {
	test("are valid, and give the plugins, the use cases and the actions they need (#652)", () => {
		expect(validateSpec(blog())).toEqual([]);
		const { spec, derived } = deriveSpec(blog());
		expect(spec.entities?.Post?.plugins).toEqual(["publishable"]);
		expect(spec.repositories?.Posts?.actions).toEqual([
			"findById",
			"create",
			"update",
			"findPage",
		]);
		expect(spec.commands?.Blog?.useCases).toEqual({
			create: "CreatePost",
			list: "ListPost",
			publish: "PublishPost",
			unpublish: "UnpublishPost",
		});
		expect(spec.useCases?.PublishPost).toEqual({
			generic: "publish",
			repository: "Posts",
			route: { method: "post", path: "/posts/{id}/publish" },
			access: { scopes: ["posts:publish"] },
		});
		const origin = { formula: "publishable", version: "1.0.0" };
		expect(
			derived.find(({ path }) => path.join(".") === "entities.Post.plugins.0"),
		).toEqual({
			path: ["entities", "Post", "plugins", 0],
			value: "publishable",
			from: [["entities", "Post", "formulas", 0]],
			origin,
		});
		expect(
			derived.find(({ path }) => path.join(".") === "useCases.PublishPost")
				?.origin,
		).toEqual(origin);
		// What is derived from a use case of a resource is told at the resource.
		expect(derived.find(({ path }) => path.at(-1) === "actions")?.from).toEqual(
			[["commands", "Blog", "resources", "Posts"]],
		);
	});

	test("the schema takes them, and deriving again changes nothing (#652)", () => {
		expect(Schema.Compile(specSchema as never).Check(blog())).toBe(true);
		const once = deriveSpec(blog());
		const again = deriveSpec(once.spec);
		expect(again.spec).toBe(once.spec);
		expect(validateSpec(once.spec)).toEqual([]);
		expect(normalizeSpec(once.spec)).toEqual(normalizeSpec(blog()));
	});

	test("generate the formula and the resource, not what they give (#652)", () => {
		expect(contentsOf(blog(), "entities.ts")).toContain(
			"formulas: (ctx) => [ctx.publishable],",
		);
		expect(contentsOf(blog(), "entities.ts")).not.toContain("plugins:");
		expect(contentsOf(blog(), "commands.ts")).toMatchSnapshot();
		expect(generate(blog()).map(({ path }) => path)).not.toContain(
			"src/domain/use-cases.ts",
		);
		const cut = blog({
			entities: post({
				change: ["title"],
				formulas: [{ use: "publishable", without: ["unpublish"] }],
			}),
		});
		expect(contentsOf(cut, "entities.ts")).toContain(
			'formulas: (ctx) => [{ use: ctx.publishable, without: ["unpublish"] }],',
		);
	});

	test("are canonical: equal however they are written (#652)", () => {
		const long = blog({
			entities: post({
				change: ["title"],
				formulas: [{ use: "publishable", without: [] }],
			}),
			...served({
				path: "/posts",
				actions: ["list", "create"],
				access: { publish: { scopes: ["posts:publish"] } },
			}),
		});
		expect(normalizeSpec(long)).toEqual(normalizeSpec(blog()));
		const all = compactSpec(
			normalizeSpec(blog({ ...served({ path: "/posts" }) })),
		);
		expect(all.commands?.Blog).toEqual({
			resources: { Posts: { path: "/posts" } },
		});
	});

	test("resources over an entity without formulas are the use cases they stand for (#652)", () => {
		const plain = blog({
			entities: post({ change: ["title"] }),
			...served({
				path: "/posts",
				actions: ["get"],
				access: { public: true },
			}),
		});
		expect(validateSpec(plain)).toEqual([]);
		const { commands, useCases } = normalizeSpec(plain);
		expect(commands?.Blog).toEqual({ useCases: { get: "GetPost" } });
		expect(useCases?.GetPost).toMatchObject({
			generic: "get",
			route: { method: "get", path: "/posts/{id}" },
			access: { public: true },
		});
		// One may be used elsewhere, as it is declared.
		expect(contentsOf(plain, "use-cases.ts")).toContain("GetPost");
	});
});

describe("mistakes", () => {
	test("in formulas are told where they are written (#652)", () => {
		const at = (formulas: unknown) =>
			issuesOf({ entities: post({ change: ["title"], formulas }) });
		expect(at(["publishble"])).toEqual([
			["entities.Post.formulas.0", "unknown_formula"],
		]);
		expect(
			validateSpec(blog({ entities: post({ formulas: ["publishble"] }) }))[0]
				?.suggestion,
		).toBe("publishable");
		expect(at("publishable")).toEqual([
			["entities.Post.formulas", "invalid_formula"],
		]);
		expect(at([1])).toEqual([["entities.Post.formulas.0", "invalid_formula"]]);
		expect(at([{ use: "publishable", without: "unpublish" }])).toEqual([
			["entities.Post.formulas.0.without", "invalid_formula"],
		]);
		expect(at([{ use: "publishable", keys: ["title"] }])).toEqual([
			["entities.Post.formulas.0.keys", "invalid_formula_option"],
		]);
		expect(at([{ use: "publishable", without: ["archive"] }])).toEqual([
			["entities.Post.formulas", "invalid_formula"],
		]);
		expect(at(["publishable", "publishable"])).toEqual([
			["entities.Post.formulas", "invalid_formula"],
		]);
		expect(
			validateSpec({
				version: 1,
				records: { Tag: { fields: { a: "text" }, formulas: [] } },
			}).map(({ code }) => code),
		).toEqual(["unknown_key"]);
	});

	test("what the entity already has is a formula_conflict at the formula (#652)", () => {
		expect(
			issuesOf({
				entities: {
					Post: {
						fields: { title: "text", publishedAt: "dateTime" },
						formulas: ["publishable"],
					},
				},
				...served({ path: "/posts", actions: [] }),
			}),
		).toEqual([["entities.Post.formulas.0", "formula_conflict"]]);
		expect(
			issuesOf({
				entities: post({
					plugins: ["publishable"],
					formulas: ["publishable"],
				}),
				...served({ path: "/posts", actions: [] }),
			}),
		).toEqual([["entities.Post.formulas.0", "formula_conflict"]]);
	});

	test("in resources are told at the resource (#652)", () => {
		const at = "commands.Blog.resources.Posts";
		const wrong = (resource: unknown, useCases?: unknown, more = {}) =>
			issuesOf(served(resource, useCases, more));
		expect(wrong({ path: "posts", actions: [] })).toEqual([
			[`${at}.path`, "invalid_resource"],
		]);
		expect(wrong({ path: "/posts", actions: ["publish"] })).toEqual([
			[`${at}.actions`, "invalid_resource"],
		]);
		expect(wrong({ path: "/posts", limits: [], actions: [] })).toEqual([
			[`${at}.limits`, "unknown_key"],
		]);
		expect(
			wrong({ path: "/posts", access: { publsh: {}, create: {} } }),
		).toEqual([[at, "invalid_formula"]]);
		expect(wrong([])).toEqual([[at, "invalid_resource"]]);
		expect(
			issuesOf({
				commands: { Blog: { resources: { Post: { path: "/posts" } } } },
				repositories: { Posts: { entity: "Post", actions: ["findById"] } },
			}),
		).toEqual([["commands.Blog.resources.Post", "wrong_kind"]]);
		// What is wrong inside an access is told there too.
		expect(
			wrong({ path: "/posts", actions: [], access: { publish: { scope: 1 } } }),
		).toEqual([[at, "unknown_key"]]);
	});

	test("an operation, a name or a route taken is a formula_conflict (#652)", () => {
		const at = "commands.Blog.resources.Posts";
		const useCases = {
			Touch: {
				generic: "publish",
				repository: "Posts",
				route: { method: "post", path: "/posts/{id}/publish" },
			},
		};
		expect(
			issuesOf(
				served(
					{ path: "/posts", actions: [] },
					{ publish: "Touch" },
					{
						useCases: { Touch: { generic: "publish", repository: "Posts" } },
					},
				),
			),
		).toEqual([[at, "formula_conflict"]]);
		expect(
			issuesOf(
				served(
					{ path: "/posts", actions: [] },
					{ touch: "Touch" },
					{
						useCases,
					},
				),
			),
		).toEqual([[at, "formula_conflict"]]);
		expect(
			issuesOf(
				served(
					{ path: "/posts", actions: [] },
					{ touch: "PublishPost" },
					{
						useCases: {
							PublishPost: { generic: "publish", repository: "Posts" },
						},
					},
				),
			),
		).toEqual([[at, "formula_conflict"]]);
	});

	test("a use case of a resource cannot be used by its name elsewhere (#652)", () => {
		expect(
			issuesOf(
				served({ path: "/posts", actions: [] }, { again: "PublishPost" }),
			),
		).toEqual([["commands.Blog.useCases.again", "formula_use_case"]]);
	});

	test("a command with nothing is still refused (#652)", () => {
		expect(
			issuesOf({ commands: { Blog: { resources: {} } } }).map(
				([, code]) => code,
			),
		).toContain("invalid_use_cases");
	});

	test("formula_not_served warns of use cases no command serves (#652)", () => {
		const command = {
			Read: { generic: "get", repository: "Posts" },
		};
		const unserved = blog({
			useCases: command,
			commands: { Blog: { useCases: { read: "Read" } } },
		});
		expect(validateSpec(unserved)).toEqual([]);
		const warnings = specWarnings(unserved).filter(
			({ code }) => code === "formula_not_served",
		);
		expect(warnings.map(({ path }) => path)).toEqual([
			["entities", "Post", "formulas"],
		]);
		expect(warnings[0]?.message).toContain('"publish", "unpublish"');
		const quiet = (spec: Spec) =>
			expect(specWarnings(spec).map(({ code }) => code)).not.toContain(
				"formula_not_served",
			);
		quiet(blog());
		quiet(
			blog({
				entities: post({
					formulas: [{ use: "publishable", without: ["publish", "unpublish"] }],
				}),
				useCases: command,
				commands: { Blog: { useCases: { read: "Read" } } },
			}),
		);
		quiet({
			version: 1,
			entities: post({ formulas: ["publishable"] }),
		} as Spec);
	});
});

describe("the readers of a spec", () => {
	test("the catalog, the graph and the diagram know them (#652)", () => {
		expect(catalog().formulas).toEqual([
			{
				name: "publishable",
				version: "1.0.0",
				description: expect.any(String),
				plugins: ["publishable"],
				options: [],
			},
		]);
		const graph = specGraphOf(blog());
		expect(graph.get("Post")?.uses).toContain("formulas.publishable");
		expect(graph.get("Blog")?.references).toContain("Posts");
		expect(diagramOf(blog())).toContain("publishedAt");
	});

	test("a standard formula gives only what a spec holds (#652)", () => {
		// Jobs, subscriptions, views and events of a formula are not written out
		// in a spec yet: the first formula with one needs that first.
		const { formulas } = StdFormulas;
		for (const formula of Object.values(formulas)) {
			const scope = scopeOf(
				blog({
					entities: post({ formulas: [formula.name] }),
				}) as unknown as Record<string, unknown>,
				{},
				[],
			);
			const Entity = new DeclarationBuilder(scope, (spec) => ({
				spec,
				formulas: [formula],
			})).declaration("Post");
			for (const { kind } of formulaPlanOf(Entity)?.parts ?? []) {
				expect(["useCase", "operation", "index"]).toContain(kind);
			}
		}
	});
});

describe("round trip", () => {
	test("the generated application is linted, typed, and extracted back unchanged (#652)", async () => {
		const spec = blog({
			entities: {
				...(blog().entities as object),
				Note: {
					fields: { text: "text", post: "Post" },
					plugins: ["archivable"],
					formulas: [{ use: "publishable", without: ["unpublish"] }],
				},
			},
			provider: "inMemory",
			repositories: {
				Posts: { entity: "Post" },
				Notes: {
					entity: "Note",
					indexes: { byText: { where: ["text"] } },
				},
			},
			useCases: { ReadNote: { generic: "get", repository: "Notes" } },
			commands: {
				...(blog().commands as object),
				Desk: {
					useCases: { read: "ReadNote" },
					resources: { Notes: { path: "/notes", actions: [] } },
				},
			},
			outputs: {
				Api: { commands: ["Blog", "Desk"], pipe: [OPENAPI] },
			},
		});
		expect(validateSpec(spec)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }]);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		const back = extractSpec(App);
		expect(canonical(back)).toEqual(canonical(spec));
		expect(back.entities?.Post).toEqual({
			fields: { title: "text", body: "text" },
			change: ["title"],
			formulas: ["publishable"],
		});
		expect(Object.keys(back.useCases ?? {})).toEqual(["ReadNote"]);
		expect(generate(back)).toEqual(generate(spec));
	}, 60_000);

	test("a spec that extends one serves the formulas of its entity (#652)", async () => {
		const { spec: base } = deriveSpec({
			version: 1,
			name: "base",
			output: { dir: "src/domain" },
			provider: "inMemory",
			entities: post({ change: ["title"], formulas: ["publishable"] }),
			repositories: {
				Posts: {
					entity: "Post",
					actions: ["findById", "findPage", "create", "update"],
				},
			},
		} as unknown as Spec);
		const extended: Record<string, ResolvedSpec> = {
			"../base": { spec: base },
		};
		const spec = blog({
			extends: ["../base"],
			provider: "inMemory",
			entities: undefined,
			repositories: undefined,
		});
		const own = JSON.parse(JSON.stringify(spec)) as Spec;
		expect(validateSpec(own, extended)).toEqual([]);
		const project = await buildProject([
			{ root: "base", spec: base },
			{ root: "blog", spec: own, extended },
		]);
		const { App } = project.domains.blog;
		expect(App.describe().useCases.PublishPost.origin).toEqual({
			formula: "publishable",
			version: "1.0.0",
		});
		expect(
			canonical(extractSpec(App, { extends: { base: "../base" } }), extended),
		).toEqual(canonical(own, extended));
	}, 60_000);
});
