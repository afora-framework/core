import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	Ownable,
} from "@afora/core";
import {
	formulaOf,
	formulaPlanOf,
	StdFormulas,
} from "@afora/core/experimental";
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
	writableSpec,
} from "../src";
import { expandFormulas, withFormulaIssues } from "../src/formulas";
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

/** Who may publish: a formula leaves it to the resource. */
const access = {
	publish: { scopes: ["posts:publish"] },
	unpublish: { scopes: ["posts:publish"] },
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
						access,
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
			...served({
				path: "/posts",
				access: { publish: access.publish },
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
				access,
			}),
		});
		expect(normalizeSpec(long)).toEqual(normalizeSpec(blog()));
		const all = compactSpec(
			normalizeSpec(blog({ ...served({ path: "/posts", access }) })),
		);
		expect(all.commands?.Blog).toEqual({
			resources: { Posts: { path: "/posts", access } },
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
				...served({ path: "/posts", actions: [], access }),
			}),
		).toEqual([["entities.Post.formulas.0", "formula_conflict"]]);
		expect(
			issuesOf({
				entities: post({
					plugins: ["publishable"],
					formulas: ["publishable"],
				}),
				...served({ path: "/posts", actions: [], access }),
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
			wrong({
				path: "/posts",
				actions: [],
				access: { ...access, publish: { scope: 1 } },
			}),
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
					{ path: "/posts", actions: [], access },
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
					{ path: "/posts", actions: [], access },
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
					{ path: "/posts", actions: [], access },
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

	test("a use case nobody gave an access is refused at the resource (#652)", () => {
		const at = "commands.Blog.resources.Posts";
		for (const given of [
			{},
			{ access: { publish: access.publish } },
			{ access: { ...access, unpublish: null } },
		]) {
			const found = validateSpec(
				blog(served({ path: "/posts", actions: [], ...given })),
			);
			expect(found.map(({ path }) => path.join("."))).toContain(at);
			expect(found.map(({ message }) => message).join()).toContain(
				"nothing says who may call",
			);
		}
	});

	test("the ones of names are told there (#652)", () => {
		const at = "commands.Blog.resources.Posts.names";
		for (const names of [
			{ archive: "archivePost" },
			{ publish: "unpublish" },
			{ publish: "a b" },
			[],
		]) {
			expect(
				issuesOf(served({ path: "/posts", actions: [], access, names })),
			).toEqual([[at, "invalid_resource"]]);
		}
	});

	test("a standard use case written by hand over options of a formula is refused (#652)", () => {
		const owned = formulaOf("owned", {
			operations: { create: { owner: { context: "me" } } },
		});
		const found = (entry: unknown, held: object) => {
			const draft = {
				spec: blog({
					entities: post({ formulas: [entry] }),
					useCases: { Write: { generic: "create", repository: "Posts" } },
					commands: { Blog: { useCases: held } },
				}) as unknown as Record<string, unknown>,
				set: () => {},
			};
			expandFormulas(draft, {}, { formulas: { owned }, context: { owned } });
			return withFormulaIssues(draft.spec, []);
		};
		const [lost, ...others] = found("owned", { write: "Write" });
		expect(others).toEqual([]);
		expect([lost?.path, lost?.code]).toEqual([
			["useCases", "Write"],
			"formula_conflict",
		]);
		expect(lost?.message).toContain('"without": ["create"]');
		// As in a command of the core, only one that is served.
		expect(found("owned", {})).toEqual([]);
		expect(
			found({ use: "owned", without: ["create"] }, { write: "Write" }),
		).toEqual([]);
	});

	test("a resource that gives no operation is refused (#652)", () => {
		const at = "commands.Blog.resources.Posts.actions";
		const nothing = { path: "/posts", actions: [] };
		const repositories = {
			Posts: { entity: "Post", actions: ["findById", "update"] },
		};
		expect(
			issuesOf({
				entities: post({}),
				repositories,
				...served(nothing),
			}),
		).toContainEqual([at, "invalid_resource"]);
		expect(
			issuesOf({
				entities: post({
					formulas: [{ use: "publishable", without: ["publish", "unpublish"] }],
				}),
				repositories,
				...served(nothing),
			}),
		).toContainEqual([at, "invalid_resource"]);
	});

	test("the options of two formulas meet in a use case, and one they both set is refused (#652)", () => {
		const owned = formulaOf("owned", {
			operations: { list: { owner: { context: "me" } } },
		});
		const listed = (options: Record<string, unknown>) =>
			formulaOf("listed", {
				useCases: {
					byTitle: {
						plugin: "list",
						options,
						access: { context: { me: "subject" } },
					},
				},
			});
		const expanded = (options: Record<string, unknown>) => {
			const formulas = { owned, listed: listed(options) };
			const set: [string, unknown][] = [];
			const draft = {
				spec: blog({
					entities: post({ formulas: ["owned", "listed"] }),
					...served({ path: "/posts", actions: ["get"] }),
				}) as unknown as Record<string, unknown>,
				set: (path: readonly (string | number)[], value: unknown) => {
					set.push([path.join("."), value]);
				},
			};
			expandFormulas(draft, {}, { formulas, context: formulas });
			return { set, issues: withFormulaIssues(draft.spec, []) };
		};
		const { set, issues } = expanded({ where: ["title"] });
		expect(issues).toEqual([]);
		expect(set.map(([, value]) => value)).toContainEqual(
			expect.objectContaining({
				generic: "list",
				options: { owner: { context: "me" }, where: ["title"] },
			}),
		);
		const [conflict] = expanded({ owner: { context: "you" } }).issues;
		expect(conflict?.path.join(".")).toBe("commands.Blog.resources.Posts");
		expect(conflict?.code).toBe("formula_conflict");
		expect(conflict?.message).toContain('"owned"');
		expect(conflict?.message).toContain('"listed"');
	});

	test("a use case of a resource cannot be used by its name elsewhere (#652)", () => {
		expect(
			issuesOf(
				served(
					{ path: "/posts", actions: [], access },
					{ again: "PublishPost" },
				),
			),
		).toEqual([["commands.Blog.useCases.again", "formula_use_case"]]);
		const of = (actions: string[], name: string) =>
			validateSpec(
				blog(served({ path: "/posts", actions, access }, { again: name })),
			)[0]?.message;
		expect(of([], "PublishPost")).toContain('with "without"');
		expect(of(["get"], "GetPost")).toContain('out of the "actions"');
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
		const about = { version: "1.0.0", description: expect.any(String) };
		const plugged = (name: string) => ({
			...about,
			name,
			plugins: [name],
			options: [],
		});
		expect(catalog().formulas).toEqual([
			plugged("publishable"),
			plugged("archivable"),
			plugged("taggable"),
			plugged("ownable"),
			{
				...plugged("authenticatable"),
				options: ["token", "values"],
				sensitive: { password: expect.any(String) },
			},
			{
				...about,
				name: "softDeletable",
				plugins: [],
				options: [],
				requires: { deletion: "soft" },
			},
			{
				...about,
				name: "searchable",
				plugins: [],
				options: ["keys", "language", "excerpts", "owner"],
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
		const { context, formulas } = StdFormulas;
		for (const formula of Object.values(formulas)) {
			const entry =
				formula.name === "authenticatable"
					? context.authenticatable({
							token: { secret: { env: "S" }, refresh: { expiresIn: 60 } },
						})
					: formula.name === "searchable"
						? context.searchable({ keys: ["title"] })
						: formula;
			const scope = scopeOf(
				blog({
					entities: post({
						formulas: [
							formula.name === "searchable"
								? { use: formula.name, keys: ["title"] }
								: formula.name,
						],
					}),
				}) as unknown as Record<string, unknown>,
				{},
				[],
			);
			const Entity = new DeclarationBuilder(scope, (spec) => ({
				spec,
				formulas: [entry],
			})).declaration("Post");
			for (const { kind } of formulaPlanOf(Entity)?.parts ?? []) {
				expect(["useCase", "operation", "index"]).toContain(kind);
			}
			expect(formulaPlanOf(Entity)?.formulas).toHaveLength(1);
		}
	});
});

describe("writableSpec", () => {
	const roundTrip = (spec: Spec): Spec =>
		JSON.parse(JSON.stringify(writableSpec(deriveSpec(spec).spec)));

	test("gives a complete spec that can be written back (#652)", () => {
		const back = roundTrip(blog());
		expect(back.entities?.Post).not.toHaveProperty("plugins");
		expect(back.commands?.Blog).toEqual(blog().commands?.Blog as never);
		expect(back.repositories?.Posts?.actions).toContain("update");
		expect(validateSpec(back)).toEqual([]);
		expect(normalizeSpec(back)).toEqual(normalizeSpec(blog()));
	});

	test("gives the use cases of a resource over an entity without formulas (#652)", () => {
		const plain = blog({
			entities: post({ change: ["title"] }),
			...served({ path: "/posts", actions: ["get"] }),
		});
		const back = roundTrip(plain);
		expect(back.commands?.Blog).toEqual({ useCases: { get: "GetPost" } });
		expect(validateSpec(back)).toEqual([]);
		expect(normalizeSpec(back)).toEqual(normalizeSpec(plain));
	});

	test("a spec written out with what its formulas give names the case (#652)", () => {
		const complete = JSON.parse(JSON.stringify(deriveSpec(blog()).spec));
		const [conflict] = validateSpec(complete);
		expect(conflict?.code).toBe("formula_conflict");
		expect(conflict?.message).toContain("read with its derived values");
	});
});

describe("round trip", () => {
	test("one command serves two entities with the same formula (#652)", async () => {
		const spec = blog({
			provider: "inMemory",
			entities: {
				...post({ formulas: ["publishable"] }),
				Page: { fields: { title: "text" }, formulas: ["publishable"] },
			},
			repositories: { Posts: { entity: "Post" }, Pages: { entity: "Page" } },
			commands: {
				Blog: {
					resources: {
						Posts: { path: "/posts", actions: ["get"], access },
						Pages: {
							path: "/pages",
							actions: ["get"],
							access,
							names: {
								get: "getPage",
								publish: "publishPage",
								unpublish: "unpublishPage",
							},
						},
					},
				},
			},
		});
		expect(validateSpec(spec)).toEqual([]);
		expect(deriveSpec(spec).spec.commands?.Blog?.useCases).toEqual({
			get: "GetPost",
			publish: "PublishPost",
			unpublish: "UnpublishPost",
			getPage: "GetPage",
			publishPage: "PublishPage",
			unpublishPage: "UnpublishPage",
		});
		const project = await buildProject([{ root: ".", spec }]);
		await lintAndTypecheck(project);
		const back = extractSpec(project.domains["."].App);
		expect(canonical(back)).toEqual(canonical(spec));
		expect(generate(back)).toEqual(generate(spec));
	}, 60_000);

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
					resources: {
						Notes: {
							path: "/notes",
							actions: [],
							access: { publish: { public: true } },
						},
					},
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

	test("a job runs an operation of a formula that a spec it extends serves (#652)", () => {
		const base = blog({ outputs: undefined });
		for (const spec of [base, deriveSpec(base).spec]) {
			const more = {
				version: 1,
				name: "more",
				provider: "inMemory",
				delivery: {},
				extends: ["../base"],
				jobs: { release: { run: "Blog.publish" } },
			} as unknown as Spec;
			expect(validateSpec(more, { "../base": { spec } })).toEqual([]);
			expect(
				validateSpec(
					{ ...more, jobs: { release: { run: "Blog.publsh" } } } as Spec,
					{ "../base": { spec } },
				)[0]?.suggestion,
			).toBe("Blog.publish");
		}
	});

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

describe("a formula of one's own with the name of a standard one", () => {
	test("SEC-122: is not extracted as the standard one", () => {
		const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
		const own = formulaOf("ownable", { plugins: [Ownable] });
		const appOf = (formula: unknown) => {
			class Post extends entityOf(Fields, {
				name: "Post",
				formulas: () => [formula as never],
			}) {}
			return applicationOf({
				name: "blog",
				provider: inMemoryProvider(),
				entities: { Post },
			});
		};
		expect(() => extractSpec(appOf(own))).toThrow(
			/"Post" has the formula "ownable", which is not the one of that name in @afora\/core/,
		);
		expect(
			extractSpec(appOf(StdFormulas.formulas.ownable)).entities?.Post?.formulas,
		).toEqual(["ownable"]);
	});
});

describe("a formula of an entity that a spec extends", () => {
	const signed = { context: { userId: "subject" } };
	const base = {
		version: 1,
		name: "base",
		entities: {
			Post: {
				fields: { title: "text" },
				change: ["title"],
				formulas: ["ownable"],
			},
		},
		repositories: { Posts: { entity: "Post" } },
		useCases: {
			DropPost: { generic: "delete", repository: "Posts", access: signed },
		},
	};
	const extended = { "../base": { spec: base } } as unknown as Readonly<
		Record<string, ResolvedSpec>
	>;
	const far = {
		"../middle": {
			spec: { version: 1, name: "middle", extends: ["../base"] },
			extends: extended,
		},
	} as unknown as Readonly<Record<string, ResolvedSpec>>;
	const RemovePost = {
		generic: "delete",
		repository: "Posts",
		access: signed,
	};
	const issuesOf = (
		more: Record<string, unknown>,
		from = "../base",
		specs = extended,
	) =>
		validateSpec({ version: 1, name: "app", extends: [from], ...more }, specs)
			.filter(({ code }) => code === "formula_conflict")
			.map(({ path }) => path.join("."));

	test("SEC-123: a use case that would lose its options is told", () => {
		const own = {
			useCases: { RemovePost },
			commands: { Blog: { useCases: { delete: "RemovePost" } } },
		};
		expect(issuesOf(own)).toEqual(["useCases.RemovePost"]);
		expect(issuesOf(own, "../middle", far)).toEqual(["useCases.RemovePost"]);
		expect(
			issuesOf({
				...own,
				useCases: {
					RemovePost: {
						...RemovePost,
						options: { owner: { context: "userId" } },
					},
				},
			}),
		).toEqual([]);
	});

	test("SEC-123: also one it inherits, where a command serves it", () => {
		const commands = { Blog: { useCases: { drop: "DropPost" } } };
		expect(issuesOf({ commands })).toEqual(["commands.Blog.useCases.drop"]);
		expect(issuesOf({ commands }, "../middle", far)).toEqual([
			"commands.Blog.useCases.drop",
		]);
		expect(issuesOf({})).toEqual([]);
	});
});
