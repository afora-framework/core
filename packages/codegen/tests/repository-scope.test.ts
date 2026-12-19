import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import {
	blueprintOf,
	entityOf,
	repositoryOf,
	Std,
	StdRecordPlugins,
} from "@afora/core";
import { jwtOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	catalog,
	compactSpec,
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	specWarnings,
	useCaseIdsOf,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const HONO = resolve(import.meta.dir, "../../hono/src/index.ts");
const STAGES = {
	stages: [
		{ name: "hono", module: HONO, export: "hono", kind: "sink" as const },
	],
};
const SECRET = "AFORA_CODEGEN_SCOPE_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";

const access = { context: { site: "claims.site" } };
const scope = { key: "siteId", context: "site" };

/** Pages of many sites, each call in the site its token names. */
const sites = {
	version: 1,
	name: "sites",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Page: {
			fields: { siteId: "string", slug: "slug", title: "text" },
			change: ["title", "siteId"],
		},
		Note: { fields: { siteId: "string", text: "text", page: "Page" } },
	},
	repositories: {
		Pages: {
			entity: "Page",
			actions: [
				"create",
				"findById",
				"findBySlug",
				"findMany",
				"findPage",
				"update",
				"delete",
				"restore",
				"exists",
			],
			deletion: "soft",
			scope,
		},
		Notes: {
			entity: "Note",
			actions: ["create", "findById", "findMany"],
			relations: ["Pages"],
			scope,
		},
	},
	useCases: {
		CreatePage: {
			generic: "create",
			repository: "Pages",
			route: { method: "post", path: "/pages", status: 201 },
			access,
		},
		GetPage: {
			generic: "get",
			repository: "Pages",
			route: { method: "get", path: "/pages/{id}" },
			access,
		},
		ListPages: {
			generic: "list",
			repository: "Pages",
			route: { method: "get", path: "/pages" },
			access,
		},
		UpdatePage: {
			generic: "update",
			repository: "Pages",
			route: { method: "patch", path: "/pages/{id}" },
			access,
		},
		DeletePage: {
			generic: "delete",
			repository: "Pages",
			route: { method: "delete", path: "/pages/{id}" },
			access,
		},
		RestorePage: {
			generic: "restore",
			repository: "Pages",
			route: { method: "post", path: "/pages/{id}/restore" },
			access,
		},
		AddPage: {
			route: { method: "post", path: "/drafts", status: 201 },
			access,
			input: { fields: { slug: "slug" } },
			response: { fields: { page: "Page", all: "Page[]" } },
			context: { fields: { site: "string" } },
			dependencies: { pages: "Pages" },
			implementation: {
				steps: [
					{
						create: "pages",
						value: { slug: "$input.slug", title: "Draft" },
						as: "page",
					},
					{ find: "pages.findMany", as: "all" },
					{ return: { page: "$page", all: "$all" } },
				],
			},
		},
		AddTwice: {
			input: { fields: { slug: "slug" } },
			response: { fields: { page: "Page" } },
			context: { fields: { site: "string" } },
			dependencies: { add: "AddPage" },
			implementation: {
				steps: [
					{ call: "add", input: { slug: "$input.slug" }, as: "added" },
					{ return: { page: "$added.page" } },
				],
			},
		},
	},
	commands: {
		Site: {
			context: { fields: { site: "string" } },
			useCases: {
				create: "CreatePage",
				get: "GetPage",
				list: "ListPages",
				update: "UpdatePage",
				delete: "DeletePage",
				restore: "RestorePage",
				add: "AddPage",
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Site"],
			pipe: [
				{
					sink: "hono",
					options: {
						auth: { jwt: { secret: { env: SECRET }, issuer: "sites" } },
					},
				},
			],
		},
	},
} as unknown as Spec;

const edited = (edit: (spec: Any) => void): Spec => {
	const copy = structuredClone(sites) as Any;
	edit(copy);
	return copy;
};
const issuesOf = (spec: Spec) =>
	validateSpec(spec, {}, STAGES).map(
		({ code, path, suggestion }) =>
			`${code}@${path.join(".")}${suggestion === undefined ? "" : ` -> ${suggestion}`}`,
	);

async function load(spec: Spec) {
	const dir = await makeProject(generate(spec, {}, STAGES));
	projects.push(dir);
	const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
	return { dir, App };
}

describe("scope of a repository", () => {
	test("validates, generates, type-checks and round trips (#352)", async () => {
		expect(issuesOf(sites)).toEqual([]);
		expect(Value.Check(specSchema, sites)).toBe(true);
		const { dir, App } = await load(sites);
		expect(JSON.stringify(generate(sites, {}, STAGES))).toContain(
			'scope: { key: \\"siteId\\", context: \\"site\\" }',
		);
		const { repositories } = App.describe();
		expect(repositories.Pages.scope).toEqual(scope);
		const extracted = extractSpec(App);
		expect(compactSpec(normalizeSpec(extracted))).toEqual(
			compactSpec(normalizeSpec(sites)),
		);
		expect(generate(extracted, {}, STAGES)).toEqual(
			generate(sites, {}, STAGES),
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 60_000);

	test("a repository without one is described and extracted as before (#352)", async () => {
		const { App } = await load({
			version: 1,
			name: "plain",
			output: { dir: "src/domain" },
			entities: { Tag: { fields: { name: "text" } } },
			repositories: { Tags: { entity: "Tag", actions: ["create"] } },
		});
		expect(App.describe().repositories.Tags).not.toHaveProperty("scope");
		expect(extractSpec(App).repositories?.Tags).not.toHaveProperty("scope");
	});

	test("two sites served over the hono sink stay apart (#352)", async () => {
		const { App } = await load(sites);
		const api = App.outputs.Api.build();
		const jwt = jwtOf({ secret: { env: SECRET }, issuer: "sites" });
		const as = async (site: string) => {
			const token = await jwt.sign({ subject: "u1", claims: { site } });
			return async (method: string, path: string, body?: unknown) => {
				const response: Response = await api.request(path, {
					method,
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				});
				const text = await response.text();
				return {
					status: response.status,
					body: (text === "" ? undefined : JSON.parse(text)) as Any,
				};
			};
		};
		const a = await as("a");
		const b = await as("b");
		const home = { slug: "home", title: "Home" };

		expect((await api.request("/pages")).status).toBe(401);

		// The same unique value in both, and only once in each.
		const ofA = await a("POST", "/pages", home);
		const ofB = await b("POST", "/pages", home);
		expect([ofA.status, ofB.status]).toEqual([201, 201]);
		expect([ofA.body.item.siteId, ofB.body.item.siteId]).toEqual(["a", "b"]);
		expect((await a("POST", "/pages", home)).status).toBe(409);
		// The input never says the site.
		expect(
			(await a("POST", "/pages", { ...home, slug: "x", siteId: "b" })).status,
		).toBe(400);

		const { id } = ofA.body.item;
		expect((await a("GET", `/pages/${id}`)).body.item.id).toBe(id);
		expect((await b("GET", `/pages/${id}`)).status).toBe(404);
		for (const [call, own] of [
			[a, id],
			[b, ofB.body.item.id],
		] as const) {
			const { body } = await call("GET", "/pages");
			expect(body.total).toBe(1);
			expect(body.items.map((item: Any) => item.id)).toEqual([own]);
		}

		// Steps read and write in the site too.
		const draft = await b("POST", "/drafts", { slug: "draft" });
		expect(draft.status).toBe(201);
		expect(draft.body.page.siteId).toBe("b");
		expect(draft.body.all.map((page: Any) => page.siteId)).toEqual(["b", "b"]);
		expect((await a("GET", "/pages")).body.total).toBe(1);

		const title = { title: "Mine" };
		expect((await b("PATCH", `/pages/${id}`, title)).status).toBe(404);
		expect((await b("DELETE", `/pages/${id}`)).status).toBe(404);
		expect((await a("GET", `/pages/${id}`)).body.item.title).toBe("Home");
		expect((await a("PATCH", `/pages/${id}`, title)).status).toBe(200);
		expect((await a("DELETE", `/pages/${id}`)).status).toBe(200);
		expect((await b("POST", `/pages/${id}/restore`)).status).toBe(404);
		expect((await a("GET", "/pages")).body.total).toBe(0);
		expect((await b("GET", "/pages")).body.total).toBe(2);
		expect((await a("POST", `/pages/${id}/restore`)).status).toBe(200);
		expect((await a("GET", `/pages/${id}`)).body.item.title).toBe("Mine");
	});
});

describe("the validator refuses a scope the core refuses", () => {
	const at = "repositories.Pages.scope";
	test.each([
		["not an object", "siteId", [`invalid_scope@${at}`]],
		["no context", { key: "siteId" }, [`invalid_scope@${at}.context`]],
		["no key", { context: "site" }, [`invalid_scope@${at}.key`]],
		[
			"a context that is not an identifier",
			{ key: "siteId", context: "site id" },
			[`invalid_scope@${at}.context`],
		],
		[
			"a misspelt option",
			{ ...scope, contxt: "site" },
			[`unknown_key@${at}.contxt`],
		],
		[
			"an unknown key",
			{ key: "nope", context: "site" },
			[`unknown_scope_key@${at}.key`],
		],
		[
			"a key with a close name",
			{ key: "siteid", context: "site" },
			[`unknown_scope_key@${at}.key -> siteId`],
		],
		[
			"an identity key",
			{ key: "id", context: "site" },
			[`invalid_scope@${at}.key`],
		],
	] as [string, unknown, string[]][])("%s (#352)", (_, given, expected) => {
		expect(
			issuesOf(
				edited((spec) => {
					spec.repositories.Pages.scope = given;
				}),
			),
		).toEqual(expected);
	});

	test("two repositories of an entity with scopes of different keys (#352)", () => {
		const withOther = (other: Record<string, unknown>) =>
			issuesOf(
				edited((spec) => {
					spec.repositories.OtherPages = {
						entity: "Page",
						actions: ["count"],
						...other,
					};
				}),
			);
		expect(withOther({ scope: { key: "title", context: "site" } })).toEqual([
			"invalid_scope@repositories.OtherPages.scope.key",
		]);
		// The same key, from another context key, and no scope at all.
		expect(withOther({ scope: { ...scope, context: "other" } })).toEqual([]);
		expect(withOther({})).toEqual([]);
	});

	test("a key the core takes or refuses, by its type (#352)", () => {
		const accepts = (Entity: Any, key: string): boolean => {
			try {
				repositoryOf({
					entity: Entity,
					actions: ["count"],
					scope: { key, context: "site" },
				} as Any);
				return true;
			} catch {
				return false;
			}
		};
		const valid = (entity: unknown, key: string): boolean =>
			!validateSpec({
				version: 1,
				properties: {
					Code: { base: "string", with: { min: 2 } },
					Maybe: { base: "string", optional: true },
					StillMaybe: { base: "Maybe" },
				},
				records: { Address: { fields: { city: "text" } } },
				entities: { Thing: entity },
				repositories: {
					Things: {
						entity: "Thing",
						actions: ["count"],
						scope: { key, context: "site" },
					},
				},
			} as unknown as Spec).some((issue) => issue.path.includes("scope"));
		const thing = (tenant: unknown) => ({ fields: { tenant } });

		for (const { name, usable } of catalog().properties) {
			// A file is never stored, and any JSON is not a text or a number.
			if (!usable || name === "file" || name === "json") continue;
			class Thing extends entityOf(
				blueprintOf(() => ({ tenant: (Std.properties as Any)[name] })),
			) {}
			expect([name, valid(thing(name), "tenant")]).toEqual([
				name,
				accepts(Thing, "tenant"),
			]);
		}
		for (const plugin of StdRecordPlugins.list) {
			class Thing extends entityOf(
				blueprintOf((ctx) => ({ name: ctx.string })),
				{ plugins: () => [plugin] } as Any,
			) {}
			for (const key of plugin.toJSON().keys) {
				expect([
					key,
					valid({ fields: { name: "string" }, plugins: [plugin.name] }, key),
				]).toEqual([key, accepts(Thing, key)]);
			}
		}
		for (const tenant of [
			"Code",
			{ enum: ["a", "b"] },
			{ money: { currency: "BRL" } },
		]) {
			expect([tenant, valid(thing(tenant), "tenant")]).toEqual([tenant, true]);
		}
		for (const tenant of [
			"json",
			"string?",
			"string[]",
			"Maybe",
			"StillMaybe",
			"Address",
			{ money: {} },
			{ fields: { a: "string" } },
		]) {
			expect([tenant, valid(thing(tenant), "tenant")]).toEqual([tenant, false]);
		}
	});

	const context = "useCases.AddPage.context";
	test.each([
		[
			"no context",
			(spec) => {
				delete spec.useCases.AddPage.context;
				delete spec.useCases.AddPage.access;
			},
			[`missing_scope_context@${context}`],
		],
		[
			"an optional key",
			(spec) => {
				spec.useCases.AddPage.context.fields.site = "string?";
			},
			[`missing_scope_context@${context}.fields.site`],
		],
		[
			"a key with a close name",
			(spec) => {
				spec.useCases.AddPage.context.fields = { sit: "string" };
				delete spec.useCases.AddPage.access;
			},
			[`missing_scope_context@${context}.fields.sit -> site`],
		],
		[
			"a blueprint by name",
			(spec) => {
				spec.blueprints = { Caller: { fields: { user: "string" } } };
				spec.useCases.AddPage.context = "Caller";
				delete spec.useCases.AddPage.access;
			},
			[`missing_scope_context@${context}`],
		],
		[
			"a context that is not declared is one issue",
			(spec) => {
				spec.useCases.AddPage.context = "Nope";
				delete spec.useCases.AddPage.access;
			},
			[`unknown_blueprint@${context}`],
		],
		[
			"through a use case it calls",
			(spec) => {
				delete spec.useCases.AddTwice.context;
			},
			["missing_scope_context@useCases.AddTwice.context"],
		],
		[
			"through a standard use case it calls",
			(spec) => {
				spec.useCases.AddTwice = {
					input: { fields: {} },
					response: { fields: { done: "boolean" } },
					dependencies: { create: "CreatePage" },
					implementation: { steps: [{ return: { done: true } }] },
				};
			},
			["missing_scope_context@useCases.AddTwice.context"],
		],
		[
			"through the relations of its repository",
			(spec) => {
				delete spec.repositories.Notes.scope;
				spec.useCases.CountNotes = {
					input: { fields: {} },
					response: { fields: { notes: "Note[]" } },
					dependencies: { notes: "Notes" },
					implementation: {
						steps: [
							{ find: "notes.findMany", as: "all" },
							{ return: { notes: "$all" } },
						],
					},
				};
			},
			["missing_scope_context@useCases.CountNotes.context"],
		],
		[
			"a use case written by hand",
			(spec) => {
				spec.useCases.Hand = {
					input: { fields: {} },
					response: { fields: {} },
					dependencies: { pages: "Pages" },
					implementation: { import: "../hand#Hand" },
				};
			},
			["missing_scope_context@useCases.Hand.context"],
		],
	] as [string, (spec: Any) => void, string[]][])(
		"a use case without the context key: %s (#352)",
		(_, edit, expected) => {
			expect(issuesOf(edited(edit))).toEqual(expected);
		},
	);

	test.each([
		[
			"create: omit",
			(spec) => {
				spec.useCases.CreatePage.options = { omit: ["siteId"] };
			},
			"invalid_generic_option@useCases.CreatePage.options.omit",
		],
		[
			"create: values",
			(spec) => {
				spec.useCases.CreatePage.options = { values: { siteId: "b" } };
			},
			"invalid_generic_option@useCases.CreatePage.options.values",
		],
		[
			"create: computed",
			(spec) => {
				spec.useCases.CreatePage.options = {
					computed: ["siteId"],
					before: { import: "../before#before" },
				};
			},
			"invalid_generic_option@useCases.CreatePage.options.computed",
		],
		[
			"list: where",
			(spec) => {
				spec.useCases.ListPages.options = { where: ["siteId"] };
			},
			"invalid_generic_option@useCases.ListPages.options.where",
		],
		[
			"restore without exists",
			(spec) => {
				spec.repositories.Pages.actions.pop();
			},
			"generic_requires_action@useCases.RestorePage.repository",
		],
		[
			"update with no other key to change",
			(spec) => {
				spec.entities.Page.change = ["siteId"];
			},
			"generic_unavailable@useCases.UpdatePage.generic",
		],
	] as [string, (spec: Any) => void, string][])(
		"a standard use case: %s (#352)",
		(_, edit, expected) => {
			expect(issuesOf(edited(edit))).toEqual([expected]);
		},
	);

	test("a standard use case that does not read the repository needs no key (#352)", () => {
		const spec = edited((given) => {
			given.useCases.Logout = { generic: "logout", repository: "Pages" };
			given.useCases.Bye = {
				input: { fields: {} },
				response: { fields: { done: "boolean" } },
				dependencies: { logout: "Logout" },
				implementation: { steps: [{ return: { done: true } }] },
			};
		});
		expect(issuesOf(spec)).toEqual([]);
	});

	test("the ids of an input leave out the key of the scope (#352)", () => {
		const spec = edited((given) => {
			given.entities.Page.fields.siteId = "id";
		});
		expect(useCaseIdsOf(spec, "CreatePage").input).toEqual({});
		expect(useCaseIdsOf(spec, "UpdatePage").input).toEqual({ id: "string" });
	});
});

const DRIZZLE = resolve(import.meta.dir, "../../drizzle/src/index.ts");
const DRIZZLE_SQLITE = Bun.resolveSync("drizzle-orm/bun-sqlite", DRIZZLE);

describe("a scoped repository on Drizzle", () => {
	const providers = [
		{
			name: "drizzle",
			module: DRIZZLE,
			export: "drizzleProvider",
			tables: { export: "drizzleTableOf", dialect: "sqlite" },
		},
	];
	const onDrizzle = edited((spec) => {
		spec.provider = {
			use: "drizzle",
			options: { db: { import: "./db.ts#db" } },
		};
		delete spec.entities.Note;
		delete spec.repositories.Notes;
		// Declared last, without a scope: the table is still the scoped one.
		spec.repositories.AllPages = { entity: "Page", actions: ["count"] };
	});

	test("the generated table has the scope, and two tenants stay apart in it (#352)", async () => {
		const options = { ...STAGES, providers } as Any;
		expect(validateSpec(onDrizzle, {}, options)).toEqual([]);
		const files = generate(onDrizzle, {}, options);
		expect(
			files.find((file) => file.path === "src/domain/schema.ts")?.contents,
		).toMatch(
			/drizzleTableOf\(Page, \{\s*dialect: "sqlite",\s*scope: "siteId",?\s*\}\)/,
		);

		const dir = await makeProject(files, {
			"src/domain/db.ts": `import { Database } from "bun:sqlite";
import { drizzle } from ${JSON.stringify(DRIZZLE_SQLITE)};
import { tables } from "./schema";
import { getTableConfig } from ${JSON.stringify(Bun.resolveSync("drizzle-orm/sqlite-core", DRIZZLE))};
const raw = new Database(":memory:");
export const db = drizzle(raw);
// The table and the indexes as the generated schema declares them.
export const create = () => {
	const { name, columns, indexes } = getTableConfig(tables.Page as never);
	raw.run(\`create table "\${name}" (\${columns.map((column) => \`"\${column.name}" \${column.getSQLType()}\${column.primary ? " primary key" : ""}\${column.isUnique ? " unique" : ""}\`).join(", ")})\`);
	for (const { config } of indexes) {
		raw.run(\`create \${config.unique ? "unique " : ""}index "\${config.name}" on "\${name}" (\${config.columns.map((column) => \`"\${(column as { name: string }).name}"\`).join(", ")})\`);
	}
};
`,
		});
		projects.push(dir);
		const { create } = (await import(join(dir, "src/domain/db.ts"))) as Any;
		create();
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const site = App.commands.Site;
		const as = (name: string) => ({ context: { site: name } });
		const home = { slug: "home", title: "Home" };
		const { item } = await site.run("create", home, as("a"));
		await site.run("create", home, as("b"));
		const failure = (call: Promise<unknown>) =>
			call.then(
				() => "none",
				(error) => error.name,
			);
		expect(await failure(site.run("create", home, as("a")))).toBe(
			"RepositoryUniqueViolation",
		);
		expect((await site.run("list", {}, as("a"))).total).toBe(1);
		expect((await site.run("get", { id: item.id }, as("a"))).item.slug).toBe(
			"home",
		);
		for (const [operation, input] of [
			["get", { id: item.id }],
			["update", { id: item.id, title: "Mine" }],
			["delete", { id: item.id }],
		] as const) {
			expect(await failure(site.run(operation, input, as("b")))).toBe(
				"UseCaseEntityNotFound",
			);
		}
	});
});

describe("a tenant the client chooses", () => {
	const warningsOf = (edit: (spec: Any) => void) =>
		specWarnings(
			edited((spec) => {
				spec.outputs.Api.pipe[0].options.context = {
					headers: { site: "x-site" },
				};
				edit(spec);
			}),
		);
	const at = (operation: string) => `commands.Site.useCases.${operation}`;

	test("a header that gives the context key of a scope is a warning (#352)", () => {
		const warnings = warningsOf((spec) => {
			delete spec.useCases.GetPage.access;
			spec.useCases.AddPage.access = { context: { other: "claims.site" } };
		});
		expect(
			warnings.map(({ code, path }) => `${code}@${path.join(".")}`),
		).toEqual([
			`tenant_from_header@${at("get")}`,
			`tenant_from_header@${at("add")}`,
		]);
		expect(warnings[0]?.message).toContain('"x-site"');
		expect(warnings[0]?.message).toContain(
			'"access": { "context": { "site": "claims.site" } }',
		);
	});

	test("the claim, another header or no scope is none (#352)", () => {
		expect(warningsOf(() => {})).toEqual([]);
		expect(
			warningsOf((spec) => {
				delete spec.useCases.GetPage.access;
				spec.outputs.Api.pipe[0].options.context = {
					headers: { locale: "accept-language" },
				};
			}),
		).toEqual([]);
		expect(
			warningsOf((spec) => {
				delete spec.useCases.GetPage.access;
				delete spec.repositories.Pages.scope;
				delete spec.repositories.Notes.scope;
			}),
		).toEqual([]);
	});
});

describe("what reaches a scoped repository from around it", () => {
	test("deriveSpec gives exists to a scoped repository that restores (#352)", () => {
		const { spec } = deriveSpec(
			edited((draft) => {
				delete draft.repositories.Pages.actions;
			}),
			{},
			STAGES,
		) as Any;
		expect(spec.repositories.Pages.actions).toContain("exists");
		expect(issuesOf(spec)).toEqual([]);
	});

	test("auth.check cannot read a scoped repository (#352)", () => {
		const check = (repository: string) =>
			issuesOf(
				edited((spec) => {
					spec.repositories.AllPages = {
						entity: "Page",
						actions: ["findById"],
					};
					spec.outputs.Api.pipe[0].options.auth.check = {
						repository,
						versionFrom: "version",
					};
				}),
			);
		expect(check("Pages")).toEqual([
			"invalid_stage_options@outputs.Api.pipe.0.options.auth.check.repository",
		]);
		expect(check("AllPages")).toEqual([]);
	});

	const withBooks = (key: string, edit: (spec: Any) => void = () => {}) =>
		issuesOf(
			edited((spec) => {
				spec.entities.Book = { fields: { name: "text" } };
				spec.entities.Page.fields.bookId = "id";
				spec.repositories.Books = {
					entity: "Book",
					actions: ["create", "findById", "delete"],
				};
				spec.repositories.Pages.scope = { key, context: "site" };
				delete spec.repositories.Notes;
				delete spec.entities.Note;
				delete spec.useCases.AddPage;
				delete spec.useCases.AddTwice;
				delete spec.commands.Site.useCases.add;
				spec.repositories.Pages.parents = {
					bookId: { repository: "Books", onDelete: "cascade" },
				};
				spec.useCases.DeleteBook = { generic: "delete", repository: "Books" };
				edit(spec);
			}),
		);
	const steps = (context?: unknown) => (spec: Any) => {
		spec.useCases.DeleteBook = {
			input: { fields: { id: "id" } },
			response: { fields: { id: "id" } },
			...(context === undefined ? {} : { context }),
			dependencies: { books: "Books" },
			implementation: {
				steps: [
					{ delete: "books", value: "$input.id" },
					{ return: { id: "$input.id" } },
				],
			},
		};
	};

	test("a delete whose children are scoped needs their context key (#352)", () => {
		expect(withBooks("siteId")).toEqual([
			"missing_scope_context@useCases.DeleteBook.repository",
		]);
		expect(withBooks("siteId", steps())).toEqual([
			"missing_scope_context@useCases.DeleteBook.context",
		]);
		expect(withBooks("siteId", steps({ fields: { site: "string" } }))).toEqual(
			[],
		);
		// The parent is the tenant: its id scopes the children.
		expect(withBooks("bookId")).toEqual([]);
	});

	test("an owner cannot be the key of the scope from another context key (#352)", () => {
		const owner = (context: string) =>
			issuesOf(
				edited((spec) => {
					spec.useCases.GetPage.options = { owner: { key: "siteId", context } };
				}),
			);
		expect(owner("userId")).toEqual([
			"invalid_generic_option@useCases.GetPage.options.owner",
		]);
		expect(owner("site")).toEqual([]);
	});
});
