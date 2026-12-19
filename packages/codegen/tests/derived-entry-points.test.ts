import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Value } from "typebox/value";
import {
	checkSpec,
	deriveSpec,
	diagramOf,
	extractSpec,
	generate,
	generateClient,
	generateValidators,
	loadSpec,
	normalizeSpec,
	type ResolvedSpec,
	repairSpec,
	resolveExtended,
	type Spec,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { type CodegenEvent, main } from "../src/main";
import { makeProject, removeProject } from "./project";

// biome-ignore lint/suspicious/noExplicitAny: specs the tests change, and applications loaded dynamically
type Any = any;

const dirs: string[] = [];
const projects: string[] = [];
afterAll(async () => {
	await Promise.all(dirs.map((dir) => rm(dir, { recursive: true })));
	await Promise.all(projects.map(removeProject));
});

const folder = async (files: Record<string, unknown>): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "afora-derived-"));
	dirs.push(dir);
	for (const [path, value] of Object.entries(files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), JSON.stringify(value));
	}
	return dir;
};

const OPENAPI = {
	sink: "openapi",
	options: { info: { title: "Blog", version: "1.0.0" } },
};

/** Posts and their authors, with nothing written that can be derived. */
const bare = (change: (spec: Any) => void = () => {}): Spec => {
	const spec: Any = {
		version: 1,
		name: "blog",
		provider: "inMemory",
		entities: {
			Author: { fields: { name: "text" } },
			Post: { fields: { title: "text", slug: "slug", author: "Author" } },
		},
		repositories: {
			Authors: { entity: "Author" },
			Posts: { entity: "Post" },
		},
		exceptions: { PostNotFound: { layer: "use-case", status: 404 } },
		useCases: {
			ListPosts: {
				generic: "list",
				repository: "Posts",
				access: { public: true },
			},
			AddAuthor: {
				generic: "create",
				repository: "Authors",
				access: { scopes: ["authors:write"] },
			},
			ReadPost: {
				input: { fields: { slug: "slug" } },
				response: { fields: { post: "Post" } },
				dependencies: { posts: "Posts" },
				errors: ["PostNotFound"],
				access: { public: true },
				route: { method: "get", path: "/posts/{slug}" },
				implementation: {
					steps: [
						{ find: "posts.findBySlug", args: ["$input.slug"], as: "post" },
						{ ensure: "exists", value: "$post", error: "PostNotFound" },
						{ return: { post: "$post" } },
					],
				},
			},
		},
		outputs: { Api: { pipe: [OPENAPI] } },
	};
	change(spec);
	return spec;
};

const at = (issues: readonly { code: string; path: readonly unknown[] }[]) =>
	issues.map(({ code, path }) => `${code}@${path.join(".")}`);

const json = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("every entry point reads the complete spec", () => {
	const raw = bare();
	const { spec: complete } = deriveSpec(raw);

	test("the raw spec fits the schema, validates and gives what the complete one gives (#466)", () => {
		expect(complete).not.toBe(raw);
		expect(Value.Check(specSchema, raw)).toBe(true);
		expect(validateSpec(raw)).toEqual([]);
		expect(specWarnings(raw)).toEqual([]);
		expect(generate(raw)).toEqual(generate(complete));
		expect(normalizeSpec(raw)).toEqual(normalizeSpec(complete));
		expect(generateClient(raw)).toEqual(generateClient(complete));
		expect(generateValidators(raw)).toEqual(generateValidators(complete));
		for (const view of ["entities", "operations", "events"] as const) {
			expect(diagramOf(raw, { view })).toBe(diagramOf(complete, { view }));
		}
		expect(diagramOf(raw, { view: "operations" })).toContain("ReadPost");
	});

	test("checkSpec derives once and answers what each function alone does (#466)", () => {
		const checked = checkSpec(raw);
		expect(checked.spec).toEqual(complete);
		expect(checked.derived).toEqual(deriveSpec(raw).derived);
		expect(checked.notes).toEqual(deriveSpec(raw).notes);
		expect(checked.issues).toEqual(validateSpec(raw));
		expect(checked.warnings).toEqual(specWarnings(raw));
		// A complete spec is left as it is.
		const again = checkSpec(checked.spec, checked.extended);
		expect(again.spec).toBe(checked.spec);
		expect(again.extended).toBe(checked.extended);
		expect(again.derived).toEqual([]);
	});

	test("the code runs, and extracting it gives the normalized spec (#466)", async () => {
		const dir = await makeProject(generate(raw));
		projects.push(dir);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const { item } = await App.commands.AuthorCommands.run("addAuthor", {
			name: "Ada",
		});
		expect(item.name).toBe("Ada");
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(raw));
	});

	test("check, generate and diagram of the CLI take it, and write nothing in afora.json (#466)", async () => {
		const dir = await folder({ "afora.json": raw });
		const before = await readFile(join(dir, "afora.json"), "utf8");
		const run = async (...args: string[]) => {
			const events: CodegenEvent[] = [];
			const cwd = process.cwd();
			process.chdir(dir);
			try {
				const code = await main(args, { reporter: (e) => events.push(e) });
				return { code, events };
			} finally {
				process.chdir(cwd);
			}
		};
		for (const command of ["check", "generate", "diagram"]) {
			const { code, events } = await run(command);
			expect([
				command,
				code,
				events.filter((e) => e.kind === "issues"),
			]).toEqual([command, 0, []]);
		}
		expect((await run("generate", "--check")).code).toBe(0);
		expect((await run("validators", "--allow-skipped")).code).toBe(0);
		expect(
			(await run("client", "--from", "afora.json", "--allow-skipped")).code,
		).toBe(0);
		expect(await readFile(join(dir, "afora.json"), "utf8")).toBe(before);
	});

	test("the CLI tells the notes beside the warnings (#466)", async () => {
		const dir = await folder({
			"afora.json": bare((spec) => {
				delete spec.useCases.AddAuthor.access;
			}),
		});
		const events: CodegenEvent[] = [];
		const code = await main(["check", join(dir, "afora.json")], {
			reporter: (event) => events.push(event),
		});
		expect(code).toBe(0);
		expect(
			events.flatMap((e) => (e.kind === "warnings" ? at(e.warnings) : [])),
		).toEqual(["served_without_access@useCases.AddAuthor"]);
	});
});

describe("a spec that is extended", () => {
	const lib = bare((spec) => {
		spec.name = "lib";
		delete spec.outputs;
	});
	const app = {
		version: 1,
		extends: ["./lib"],
		provider: "inMemory",
		commands: { Blog: { useCases: { list: "ListPosts" } } },
		outputs: { Api: { commands: ["Blog"], pipe: [] } },
	} as unknown as Spec;

	test("is derived when it is loaded, bottom-up, and the root stays as written (#466)", async () => {
		const top = { ...app, extends: ["./middle"] };
		const middle = {
			version: 1,
			name: "middle",
			extends: ["../lib"],
			entities: { Shelf: { fields: { post: "Post" } } },
			repositories: { Shelves: { entity: "Shelf", actions: ["findById"] } },
		};
		const dir = await folder({
			"afora.json": top,
			"middle/afora.json": middle,
			"lib/afora.json": lib,
		});
		const loaded = await loadSpec(join(dir, "afora.json"));
		expect(loaded.spec).toEqual(top);
		const held = loaded.extended["./middle"] as ResolvedSpec;
		expect(held.spec.repositories?.Shelves?.relations).toEqual(["Posts"]);
		const inherited = held.extends?.["../lib"] as ResolvedSpec;
		expect(inherited.spec.repositories?.Posts).toEqual({
			entity: "Post",
			relations: ["Authors"],
			actions: ["findBySlug", "findPage"],
		});
		expect(validateSpec(loaded.spec, loaded.extended)).toEqual([]);
		const found = await resolveExtended(top, join(dir, "afora.json"), {
			root: dir,
		});
		expect(found).toEqual(loaded.extended);
	});

	test("given raw to a function, it is derived there too (#466)", () => {
		const extended = { "./lib": { spec: lib } };
		const before = JSON.stringify(extended);
		expect(validateSpec(app, extended)).toEqual([]);
		expect(generate(app, extended)).toEqual(
			generate(app, { "./lib": { spec: deriveSpec(lib).spec } }),
		);
		expect(JSON.stringify(extended)).toBe(before);
	});

	test("one reached twice is completed once, so that it is the same (#466)", () => {
		const shared: ResolvedSpec = { spec: lib };
		const extended = {
			"./a": {
				spec: { version: 1, name: "a", extends: ["./lib"] } as Spec,
				extends: { "./lib": shared },
			},
			"./lib": shared,
		};
		const spec = { ...app, extends: ["./a", "./lib"] };
		expect(validateSpec(spec, extended)).toEqual([]);
	});

	test("the catalogs reach it, so its transaction is derived as in its own generation (#466)", async () => {
		const providers = [
			{ name: "db", module: "db", export: "db", isolatesTransactions: true },
		];
		const limited = bare((spec) => {
			spec.provider = { use: "db" };
			spec.useCases.AddAuthor = {
				input: { fields: { name: "text" } },
				response: { fields: { author: "Author" } },
				dependencies: { authors: "Authors" },
				errors: ["PostNotFound"],
				access: {},
				implementation: {
					steps: [
						{ find: "authors.count", as: "count" },
						{
							ensure: "lessThan",
							value: "$count",
							other: 9,
							error: "PostNotFound",
						},
						{ create: "authors", value: { name: "$input.name" }, as: "author" },
						{ return: { author: "$author" } },
					],
				},
			};
		});
		const dir = await folder({
			"afora.json": { version: 1, extends: ["./lib"] },
			"lib/afora.json": limited,
		});
		const { extended } = await loadSpec(join(dir, "afora.json"), { providers });
		expect(extended["./lib"]?.spec.commands?.AuthorCommands).toMatchObject({
			transaction: true,
		});
	});
});

describe("what is wrong is told on what the author wrote", () => {
	test("an issue of a derived action points at the step that uses it (#466)", () => {
		const spec = bare((spec) => {
			spec.useCases.ReadPost.implementation.steps[0].find = "posts.findByTitle";
		});
		const issues = validateSpec(spec);
		expect(at(issues)).toEqual([
			"action_not_unique@useCases.ReadPost.implementation.steps.0",
		]);
		expect(issues[0]?.message).toContain('"repositories.Posts.actions"');
		expect(issues[0]?.message).toContain("derived");
	});

	test("a warning of a derived command points at its use case (#466)", () => {
		const spec = bare((spec) => {
			spec.provider = { import: "../provider#provider" };
			spec.useCases.AddAuthor = {
				input: { fields: { name: "text" } },
				response: { fields: { author: "Author" } },
				dependencies: { authors: "Authors" },
				errors: ["PostNotFound"],
				access: {},
				implementation: {
					steps: [
						{ find: "authors.count", as: "count" },
						{
							ensure: "lessThan",
							value: "$count",
							other: 9,
							error: "PostNotFound",
						},
						{ create: "authors", value: { name: "$input.name" }, as: "author" },
						{ return: { author: "$author" } },
					],
				},
			};
		});
		const [warning, ...others] = specWarnings(spec);
		expect(others).toEqual([]);
		expect(at([warning as Any])).toEqual([
			"read_then_write_without_transaction@useCases.AddAuthor",
		]);
		expect(warning?.message).toContain(
			'The command "AuthorCommands" is derived',
		);
	});

	test("every path of an issue, for any mistake, is one the author can open (#466)", () => {
		const junk = [null, 1, "x", [], {}, "findByNope"];
		const source = json(bare());
		const exists = (spec: Any, path: readonly (string | number)[]) =>
			path.reduce<Any>((node, key) => node?.[key], spec) !== undefined;
		let derived = 0;
		const visit = (value: unknown, path: (string | number)[]): void => {
			for (const other of path.length === 0 ? [] : junk) {
				const copy = json(source);
				const parent = path
					.slice(0, -1)
					.reduce<Any>((node, key) => node[key], copy);
				parent[path.at(-1) as string] = other;
				const checked = checkSpec(copy);
				for (const { path: told, code } of [
					...checked.issues,
					...checked.warnings,
				]) {
					for (const part of checked.derived) {
						derived++;
						const inside = part.path.every((key, i) => told[i] === key);
						expect([path, other, code, told, inside]).toEqual([
							path,
							other,
							code,
							told,
							false,
						]);
					}
					// A missing key is told where it goes: in a declaration that exists.
					expect([told, exists(copy, told.slice(0, 2))]).toEqual([told, true]);
				}
			}
			if (typeof value !== "object" || value === null) return;
			for (const [key, inner] of Object.entries(value)) {
				visit(inner, [...path, key]);
			}
		};
		for (const key of ["entities", "repositories", "useCases", "exceptions"]) {
			for (const [name, value] of Object.entries(source[key])) {
				for (const [field, inner] of Object.entries(value as Any)) {
					visit(inner, [key, name, field]);
				}
			}
		}
		expect(derived).toBeGreaterThan(100);
	});

	test("a fix edits only what is written, and the repaired spec derives the rest (#466)", () => {
		const spec = bare((spec) => {
			spec.commands = { Authors: { useCases: { add: "AddAuthor" } } };
			spec.outputs.Admin = { commands: ["Authors"], pipe: [] };
		});
		const issues = validateSpec(spec);
		const fix = issues.find(({ code }) => code === "name_collision")?.fix;
		expect(fix?.safety).toBe("safe");
		// `relations` of Posts names the repository, and is not in the file.
		expect(fix?.ops.map(({ path }) => path)).toEqual([
			"/useCases/AddAuthor/repository",
			"/repositories/AuthorsRepository",
		]);
		const { spec: repaired } = repairSpec(spec, issues);
		expect(repaired.repositories).toEqual({
			AuthorsRepository: { entity: "Author" },
			Posts: { entity: "Post" },
		});
		expect(validateSpec(repaired)).toEqual([]);
		expect(deriveSpec(repaired).spec.repositories?.Posts?.relations).toEqual([
			"AuthorsRepository",
		]);
	});

	test("invalid_commands says to list the declared commands (#466)", () => {
		const spec = bare((spec) => {
			spec.commands = {
				Blog: {
					useCases: { a: "ListPosts", b: "AddAuthor", c: "ReadPost" },
				},
			};
		});
		const told = validateSpec(spec);
		expect(at(told)).toEqual(["invalid_commands@outputs.Api.commands"]);
		expect(told[0]?.message).toContain('"Blog"');
		expect(at(checkSpec(spec).notes)).toEqual([
			"command_not_served@commands.Blog",
		]);
	});

	test("a repository whose actions cannot be derived is asked for them (#466)", () => {
		const spec = bare((spec) => {
			spec.useCases.ReadPost.implementation = { import: "../read#ReadPost" };
		});
		const told = validateSpec(spec);
		expect(at(told)).toContain("invalid_option@repositories.Posts.actions");
		expect(told.map(({ message }) => message).join()).toContain(
			'List in "actions"',
		);
	});
});

describe("the status of an exception", () => {
	test("reaches every output, unless one says another (#466)", () => {
		const spec = bare((spec) => {
			spec.outputs.Admin = { statuses: { PostNotFound: 410 }, pipe: [] };
		});
		const outputs = normalizeSpec(spec).outputs;
		expect(outputs?.Api?.statuses).toEqual({ PostNotFound: 404 });
		expect(outputs?.Admin?.statuses).toEqual({ PostNotFound: 410 });
		expect(normalizeSpec(spec).exceptions?.PostNotFound).toEqual({
			layer: "use-case",
		});
	});

	test("is an integer from 400 to 599 (#466)", () => {
		for (const status of [200, 399, 600, 404.5, "404", null]) {
			const spec = bare((spec) => {
				spec.exceptions.PostNotFound.status = status;
			});
			expect([status, at(validateSpec(spec))]).toEqual([
				status,
				["invalid_status@exceptions.PostNotFound.status"],
			]);
			expect(Value.Check(specSchema, spec)).toBe(false);
		}
	});
});

describe("scope and delivery are kept", () => {
	const HONO = resolve(import.meta.dir, "../../hono/src/index.ts");
	const options = {
		stages: [
			{ name: "hono", module: HONO, export: "hono", kind: "sink" as const },
		],
	};
	const access = { context: { site: "claims.site" } };
	const sites = (change: (spec: Any) => void = () => {}): Spec => {
		const spec: Any = {
			version: 1,
			provider: "inMemory",
			entities: { Page: { fields: { siteId: "string", slug: "slug" } } },
			repositories: {
				Pages: { entity: "Page", scope: { key: "siteId", context: "site" } },
			},
			exceptions: { PageNotFound: { layer: "use-case", status: 404 } },
			useCases: {
				AddPage: { generic: "create", repository: "Pages", access },
				ReadPage: {
					input: { fields: { slug: "slug" } },
					context: { fields: { site: "string" } },
					response: { fields: { page: "Page" } },
					dependencies: { pages: "Pages" },
					errors: ["PageNotFound"],
					access,
					implementation: {
						steps: [
							{ find: "pages.findBySlug", args: ["$input.slug"], as: "page" },
							{ ensure: "exists", value: "$page", error: "PageNotFound" },
							{ return: { page: "$page" } },
						],
					},
				},
				// Who calls is another key: a context on the command would leave it out.
				WhoAmI: {
					input: { fields: { name: "string" } },
					context: { fields: { userId: "string" } },
					response: { fields: { userId: "string" } },
					access: { context: { userId: "subject" } },
					implementation: {
						steps: [{ return: { userId: "$context.userId" } }],
					},
				},
			},
			outputs: { Api: { pipe: [OPENAPI] } },
		};
		change(spec);
		return spec;
	};

	test("a derived command declares the context key of the scope, and keeps the tenants apart (#466)", async () => {
		const spec = sites();
		expect(validateSpec(spec, {}, options)).toEqual([]);
		expect(deriveSpec(spec).spec.repositories?.Pages).toEqual({
			entity: "Page",
			scope: { key: "siteId", context: "site" },
			actions: ["findBySlug", "create"],
		});
		const dir = await makeProject(generate(spec, {}, options));
		projects.push(dir);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const { PageCommands, AppCommands } = App.commands;
		// With no context of its own, a command gives each operation that of its use case.
		expect(PageCommands.context).toBeUndefined();
		for (const operation of ["addPage", "readPage"]) {
			expect(
				Object.keys(PageCommands.useCases[operation].context.properties),
			).toEqual(["site"]);
		}
		const input = { slug: "home" };
		await PageCommands.run("addPage", input, { context: { site: "a" } });
		const { page } = await PageCommands.run("readPage", input, {
			context: { site: "a" },
		});
		expect(page.siteId).toBe("a");
		expect(
			PageCommands.run("readPage", input, { context: { site: "b" } }),
		).rejects.toThrow();
		expect(PageCommands.run("readPage", input)).rejects.toThrow();
		expect(
			await AppCommands.run(
				"whoAmI",
				{ name: "x" },
				{ context: { userId: "u" } },
			),
		).toEqual({ userId: "u" });
	});

	test("a use case without the key is refused where it is declared (#466)", () => {
		const spec = sites((spec) => {
			spec.useCases.ReadPage.context = { fields: { other: "string" } };
		});
		expect(at(validateSpec(spec))).toContain(
			"missing_scope_context@useCases.ReadPage.context",
		);
	});

	test("a tenant taken from a header is told on the use case of a derived command (#466)", () => {
		const spec = sites((spec) => {
			delete spec.useCases.ReadPage.access.context;
			spec.useCases.ReadPage.access = {};
			spec.outputs.Api.pipe = [
				{ sink: "hono", options: { context: { headers: { site: "x-site" } } } },
			];
		});
		expect(at(specWarnings(spec, {}, options))).toContain(
			"tenant_from_header@useCases.ReadPage",
		);
	});

	test("delivery stays, and a command that reaches Deliveries gets no transaction of its own (#466)", () => {
		const spec = bare((spec) => {
			spec.delivery = { retention: { days: 30 } };
			spec.useCases.AddAuthor = {
				input: { fields: { name: "text" } },
				response: { fields: { author: "Author" } },
				dependencies: { authors: "Authors" },
				errors: ["PostNotFound"],
				access: {},
				implementation: {
					steps: [
						{ find: "authors.count", as: "count" },
						{
							ensure: "lessThan",
							value: "$count",
							other: 9,
							error: "PostNotFound",
						},
						{ create: "authors", value: { name: "$input.name" }, as: "author" },
						{ return: { author: "$author" } },
					],
				},
			};
		});
		const { spec: out } = deriveSpec(spec);
		expect(out.delivery).toEqual({ retention: { days: 30 } });
		expect(out.repositories).not.toHaveProperty("Deliveries");
		expect(validateSpec(spec)).toEqual([]);
		expect(normalizeSpec(spec).delivery).toEqual(
			normalizeSpec(out).delivery as Any,
		);
		expect(out.commands?.AuthorCommands?.transaction).toBe(true);
		const reaching = json(spec);
		reaching.repositories.Authors.actions = ["count", "create"];
		reaching.useCases.Retry = {
			input: { fields: { id: "string" } },
			response: { fields: { ok: "boolean" } },
			dependencies: { deliveries: "Deliveries", authors: "Authors" },
			access: {},
			implementation: { import: "../retry#Retry" },
		};
		expect(validateSpec(reaching)).toEqual([]);
		const derived = deriveSpec(reaching).spec.commands?.AuthorCommands;
		expect(Object.values(derived?.useCases ?? {})).toContain("Retry");
		expect(derived?.transaction).toBeUndefined();
	});
});

describe("what the sinks and the messages say", () => {
	const users = (change: (spec: Any) => void = () => {}): Any => {
		const spec: Any = {
			version: 1,
			provider: "inMemory",
			entities: {
				User: {
					fields: { name: "text", version: "integer" },
					plugins: ["authenticatable"],
					change: ["version"],
				},
			},
			repositories: { Users: { entity: "User" } },
			useCases: {
				SignUp: {
					generic: "register",
					repository: "Users",
					options: { values: { version: 0 } },
					access: { public: true },
				},
			},
			outputs: {
				Api: {
					pipe: [
						{
							sink: "hono",
							options: {
								auth: {
									jwt: { secret: { env: "AFORA_DERIVED_SECRET" } },
									check: { repository: "Users", versionFrom: "version" },
								},
							},
						},
					],
				},
			},
		};
		change(spec);
		return spec;
	};
	const hono = {
		stages: [
			{
				name: "hono",
				module: resolve(import.meta.dir, "../../hono/src/index.ts"),
				export: "hono",
				kind: "sink" as const,
			},
		],
	};

	test("the repository auth.check reads gets findById, so the sink is built (#466)", async () => {
		const spec = users();
		expect(validateSpec(spec, {}, hono)).toEqual([]);
		const { derived } = deriveSpec(spec, {}, hono);
		expect(
			derived.find(
				({ path }) => path.join(".") === "repositories.Users.actions",
			),
		).toEqual({
			path: ["repositories", "Users", "actions"],
			value: ["findById", "findByEmail", "create"],
			from: [
				["useCases", "SignUp"],
				["outputs", "Api", "pipe", 0, "options", "auth", "check"],
			],
		});
		const dir = await makeProject(generate(spec, {}, hono));
		projects.push(dir);
		process.env.AFORA_DERIVED_SECRET = "s".repeat(40);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const app = App.outputs.Api.build();
		expect((await app.request("/nothing")).status).toBe(404);
	});

	const missing = (spec: Any) =>
		validateSpec(spec).filter(({ path }) => path[0] === "repositories");

	test("a repository with no actions is told why none can be derived (#466)", () => {
		const unused = bare((spec) => {
			spec.entities.Tag = { fields: { label: "text" } };
			spec.repositories.Tags = { entity: "Tag" };
		});
		expect(missing(unused)[0]?.message).toContain("Nothing in this spec uses");
		const code = bare((spec) => {
			spec.useCases.Scan = {
				input: { fields: { id: "id" } },
				response: { fields: { id: "id" } },
				dependencies: { posts: "Posts" },
				implementation: { import: "../scan.ts#Scan" },
			};
		});
		const told = validateSpec(code);
		expect(at(told)).toEqual(["invalid_option@repositories.Posts.actions"]);
		expect(told[0]?.message).toContain('"Scan" is code');
		const typo = bare((spec) => {
			spec.entities.Tag = { fields: { label: "text" } };
			spec.repositories.Tags = { entity: "Tag" };
			spec.useCases.Tagged = {
				input: { fields: { id: "id" } },
				response: { fields: { id: "id" } },
				dependencies: { tags: "Tags" },
				implementation: {
					steps: [
						{ find: "tags.findMnay", as: "all" },
						{ return: { id: "$input.id" } },
					],
				},
			};
		});
		expect(missing(typo)[0]?.message).toContain('"tags.findMnay"');
		expect(missing(typo)[0]?.message).not.toContain("Nothing in this spec");
	});

	test("a name an extended spec took is told as such (#466)", () => {
		const lib = bare((spec) => {
			spec.name = "lib";
			spec.outputs = { LibApi: spec.outputs.Api };
		});
		const app = {
			version: 1,
			name: "app",
			extends: ["./lib"],
			useCases: {
				Mine: {
					generic: "list",
					repository: "Posts",
					access: { public: true },
				},
			},
			outputs: { Api: { pipe: [] } },
		} as unknown as Spec;
		const { notes, issues } = checkSpec(app, { "./lib": { spec: lib } });
		expect(at([...notes])).toEqual(["derived_name_taken@useCases.Mine"]);
		expect(notes[0]?.message).toContain("a spec it extends");
		expect(notes[0]?.message).not.toContain("rename");
		const invalid = issues.find(({ code }) => code === "invalid_commands");
		expect(invalid?.message).not.toContain("is in a declared command or");
		expect(invalid?.message).toContain("a name that is taken");
	});
});
