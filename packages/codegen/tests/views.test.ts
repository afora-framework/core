import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { jsonSchemaOf, outputOf } from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	deriveSpec,
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const LABEL = {
	run: "label",
	fn: { import: "../label.ts#label" },
	args: ["$.slug", "$.data.title"],
	params: { fields: { slug: "string", title: "string" } },
	returns: "string",
};
const SOURCES = {
	"src/label.ts":
		"export const label = (slug: string, title: string) => slug.concat(': ', title);\n",
};

/** A blog whose use cases answer with views, those of `views` over the ones it has. */
function spec(views: Record<string, unknown> = {}): Spec {
	return {
		version: 1,
		name: "blog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		blueprints: {
			EntryData: { fields: { title: "string", tags: "string[]" } },
			EntryPage: { fields: { total: "integer", items: "EntryView[]" } },
		},
		entities: {
			Author: {
				fields: { name: "string", email: "email", password: "password" },
				sensitive: ["email"],
			},
			Entry: {
				fields: { slug: "string", data: "EntryData", author: "Author" },
			},
			Comment: { fields: { entryId: "string", text: "string" } },
		},
		views: {
			AuthorView: { of: "Author", fields: { id: "$.id", name: "$.name" } },
			EntryView: {
				of: "Entry",
				fields: {
					id: "$.id",
					title: "$.data.title",
					firstTag: "$.data.tags.0",
					author: { view: "AuthorView", of: "$.author" },
					email: "$.author.email",
					label: LABEL,
					createdAt: "$.createdAt",
				},
			},
			CommentView: { of: "Comment", fields: { text: "$.text" } },
			EntryDetail: {
				of: "Entry",
				include: { comments: "Comment" },
				fields: {
					slug: "$.entity.slug",
					comments: { view: "CommentView", of: "$.comments" },
				},
			},
			...views,
		},
		repositories: {
			Authors: { entity: "Author", actions: ["create", "findById"] },
			Entries: {
				entity: "Entry",
				actions: ["create", "findById", "findMany", "count"],
				relations: ["Authors"],
			},
			Comments: {
				entity: "Comment",
				actions: ["create", "findMany"],
				parents: { entryId: { repository: "Entries", onDelete: "cascade" } },
			},
		},
		exceptions: { EntryNotFound: { layer: "use-case", status: 404 } },
		useCases: {
			ListEntries: {
				input: { fields: {} },
				response: "EntryPage",
				route: { method: "get", path: "/entries" },
				dependencies: { entries: "Entries" },
				implementation: {
					steps: [
						{ find: "entries.findMany", as: "entries" },
						{ find: "entries.count", as: "total" },
						{
							return: {
								total: "$total",
								items: { view: "EntryView", of: "$entries" },
							},
						},
					],
				},
			},
			ShowEntry: {
				input: { fields: { id: "string" } },
				response: "EntryDetail",
				route: { method: "get", path: "/entries/{id}" },
				errors: ["EntryNotFound"],
				dependencies: { entries: "Entries", comments: "Comments" },
				implementation: {
					steps: [
						{
							find: "entries.findById",
							args: ["$input.id"],
							include: { comments: {} },
							as: "entry",
						},
						{ ensure: "exists", value: "$entry", error: "EntryNotFound" },
						{ return: { view: "EntryDetail", of: "$entry" } },
					],
				},
			},
		},
		commands: {
			Blog: { useCases: { list: "ListEntries", show: "ShowEntry" } },
		},
	} as unknown as Spec;
}

const HASH = `$argon2id$v=19$m=8,t=1,p=1$${"c2FsdHNhbHQ"}$${"aGFzaGhhc2g"}`;

describe("views in afora.json", () => {
	test("validate, generate, run and round trip (#354)", async () => {
		const input = spec();
		expect(validateSpec(input)).toEqual([]);
		expect(Value.Check(specSchema, input)).toBe(true);
		const dir = await makeProject(generate(input), SOURCES);
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Authors, Entries, Comments } = App.repositories;
		const author = await Authors.create({
			name: "Ana",
			email: "ana@a.dev",
			password: HASH,
		});
		const entry = await Entries.create({
			slug: "hi",
			data: { title: "Hi", tags: ["a", "b"] },
			author,
		});
		await Comments.create({ entryId: entry.id, text: "First" });

		const page = JSON.parse(
			JSON.stringify(await App.commands.Blog.run("list", {})),
		);
		expect(page).toEqual({
			total: 1,
			items: [
				{
					id: entry.id,
					title: "Hi",
					firstTag: "a",
					author: { id: author.id, name: "Ana" },
					email: expect.not.stringContaining("ana"),
					label: "hi: Hi",
					createdAt: entry.toJSON().createdAt,
				},
			],
		});
		expect(await App.commands.Blog.run("show", { id: entry.id })).toEqual({
			slug: "hi",
			comments: [{ text: "First" }],
		});

		const imports = { "views.EntryView.run.label": "../label.ts#label" };
		const extracted = extractSpec(App, { imports });
		expect(normalizeSpec(extracted)).toEqual(normalizeSpec(input));
		expect(generate(extracted)).toEqual(generate(input));
	});

	test("the code generated type-checks, with strictSteps (#354)", async () => {
		const dir = await makeProject(generate(spec()), SOURCES);
		projects.push(dir);
		const { code, output } = await run(dir, "bun", "check");
		expect({ code, output: code === 0 ? "" : output }).toEqual({
			code: 0,
			output: "",
		});
	}, 30_000);

	test("the client has the view as the response, and reads what it gives (#354)", async () => {
		const { files, issues } = generateClient(spec());
		expect(issues).toEqual([]);
		const dir = await makeProject([...generate(spec()), ...files], SOURCES);
		projects.push(dir);
		const contracts = await import(join(dir, "src/client/contracts.ts"));
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const author = await App.repositories.Authors.create({
			name: "Ana",
			email: "ana@a.dev",
			password: HASH,
		});
		await App.repositories.Entries.create({
			slug: "hi",
			data: { title: "Hi", tags: [] },
			author,
		});
		const page = JSON.parse(
			JSON.stringify(await App.commands.Blog.run("list", {})),
		);
		const parsed = contracts.EntryPage.safeParse(page);
		expect(parsed.issues).toBeUndefined();
		expect(Object.keys(contracts.EntryView.properties)).toEqual(
			Object.keys(App.blueprints.EntryView.properties),
		);
		const { code, output } = await run(dir, "bun", "check");
		expect({ code, output: code === 0 ? "" : output }).toEqual({
			code: 0,
			output: "",
		});
		const { operations } = outputOf({
			name: "Api",
			commands: [App.commands.Blog],
		});
		const document = contractsDocumentOf(operations, {
			contracts: { access: "all" },
		});
		expect(validateSpec(document)).toEqual([]);
		expect(JSON.stringify(document)).toContain("firstTag");
		const openapi = JSON.stringify(jsonSchemaOf(App.blueprints.EntryPage));
		expect(openapi).toContain("firstTag");
	}, 30_000);

	test("derivation keeps the views, and finds what they need (#354)", () => {
		const input = spec() as unknown as {
			repositories: Record<string, { relations?: string[] }>;
		};
		delete input.repositories.Entries?.relations;
		const { spec: derived } = deriveSpec(input as unknown as Spec);
		const { repositories, views } = derived as unknown as typeof input & {
			views: unknown;
		};
		expect(repositories.Entries?.relations).toEqual(["Authors"]);
		expect(views).toEqual((spec() as unknown as { views: unknown }).views);
	});

	test("a spec without views may have a module of its own named views.ts (#354)", () => {
		const { views: _, ...rest } = spec() as unknown as Record<string, unknown>;
		const input = {
			...rest,
			blueprints: { EntryData: { fields: { title: "string" } } },
			commands: {},
			useCases: {
				Show: {
					input: { fields: {} },
					response: { fields: { ok: "boolean" } },
					implementation: { import: "./views.ts#Show" },
				},
			},
		} as unknown as Spec;
		expect(validateSpec(input)).toEqual([]);
	});

	test("says what is wrong and where in the view (#354)", () => {
		const issuesOf = (view: unknown) =>
			validateSpec(spec({ Wrong: view })).map(({ code, path }) => ({
				code,
				at: path.slice(2).join("."),
			}));
		const of = (fields: unknown, more: object = {}) => ({
			of: "Entry",
			fields,
			...more,
		});
		const wrong: [unknown, string, string][] = [
			[{ of: "Entri", fields: { id: "$.id" } }, "unknown_type", "of"],
			[of({}), "invalid_fields", "fields"],
			[of({ x: "$.titel" }), "unknown_path", "fields.x"],
			[of({ x: "$.data.titel" }), "unknown_path", "fields.x"],
			[of({ x: "$.slug.length" }), "unknown_path", "fields.x"],
			[of({ x: "$.data.tags.length" }), "unknown_path", "fields.x"],
			[of({ x: "slug" }), "unknown_path", "fields.x"],
			[of({ x: 1 }), "invalid_view", "fields.x"],
			[
				of({ x: { view: "Author", of: "$.author" } }),
				"unknown_view",
				"fields.x.view",
			],
			[
				of({ x: { view: "AuthorView", of: "$.autor" } }),
				"unknown_path",
				"fields.x.of",
			],
			[
				of({ x: { view: "AuthorView", of: "$.data" } }),
				"invalid_view",
				"fields.x.of",
			],
			[
				of({ x: { ...LABEL, args: ["$.slug", "$.data.titel"] } }),
				"unknown_path",
				"fields.x.args.1",
			],
			[
				of({ x: { ...LABEL, args: ["$.slug", "$.author"] } }),
				"invalid_view",
				"fields.x.args.1",
			],
			[
				of({ x: { ...LABEL, args: ["$.slug"] } }),
				"invalid_args",
				"fields.x.params",
			],
			[
				of({ x: { ...LABEL, returns: "strin" } }),
				"unknown_type",
				"fields.x.returns.type",
			],
			[
				of({ x: "$.entity.slug" }, { include: { comments: "Comments" } }),
				"unknown_type",
				"include.comments",
			],
			[of({ x: "$.id" }, { extra: 1 }), "unknown_key", "extra"],
		];
		for (const [view, code, at] of wrong) {
			expect(issuesOf(view)).toEqual([{ code, at }]);
		}
		const [titel] = validateSpec(spec({ Wrong: of({ x: "$.data.titel" }) }));
		expect(titel).toMatchObject({ suggestion: "title" });
	});

	test("the order the views are declared in says nothing (#354)", () => {
		const blueprints = {
			Shelf: { fields: { items: "Inner[]", one: "Inner" } },
		};
		const Inner = {
			of: "Author",
			fields: { name: "$.name", mail: "$.email", id: "$.id" },
		};
		const Outer = {
			of: "Shelf",
			fields: { first: "$.items.0.name", mail: "$.one.mail", id: "$.one.id" },
		};
		const Last = { of: "Outer", fields: { first: "$.first", mail: "$.mail" } };
		const contractsOf = (views: Record<string, unknown>) => {
			const base = spec() as unknown as Record<string, object>;
			const input = {
				...base,
				blueprints: { ...base.blueprints, ...blueprints },
				views: { ...base.views, ...views },
				useCases: {
					Show: {
						input: { fields: {} },
						response: "Last",
						route: { method: "get", path: "/last" },
						implementation: { import: "../show.ts#Show" },
					},
					Whole: {
						input: { fields: {} },
						response: "Outer",
						route: { method: "get", path: "/whole" },
						implementation: { import: "../show.ts#Whole" },
					},
				},
				commands: {},
			} as unknown as Spec;
			expect(validateSpec(input)).toEqual([]);
			const { files, issues } = generateClient(input);
			expect(issues).toEqual([]);
			return files.find(({ path }) => path.endsWith("contracts.ts"))?.contents;
		};
		const before = contractsOf({ Inner, Outer, Last });
		expect(before).toContain("first: ctx.optional.string");
		expect(before).toContain("mail: ctx.string");
		expect(before).not.toMatch(
			/(Last|Outer) = blueprintOf\(\(\) => \(\{\}\)\)/,
		);
		expect(contractsOf({ Last, Outer, Inner })).toBe(before);
	});

	test("a sensitive json is any value on the client, as it is sent (#354)", async () => {
		const base = spec() as unknown as Record<string, object>;
		const input = {
			...base,
			entities: {
				...base.entities,
				Client: {
					fields: { meta: "json", pin: "integer" },
					sensitive: ["meta", "pin"],
				},
			},
			views: {
				...base.views,
				ClientView: {
					of: "Client",
					fields: {
						meta: "$.meta",
						inside: "$.meta.a",
						pin: "$.pin",
						all: "$",
					},
				},
			},
			repositories: {
				...base.repositories,
				Clients: { entity: "Client", actions: ["create", "findMany"] },
			},
			useCases: {
				...base.useCases,
				ListClients: {
					input: { fields: {} },
					response: { type: "ClientView", list: true },
					route: { method: "get", path: "/clients" },
					dependencies: { clients: "Clients" },
					implementation: {
						steps: [
							{ find: "clients.findMany", as: "clients" },
							{ return: { view: "ClientView", of: "$clients" } },
						],
					},
				},
				RawClients: {
					input: { fields: {} },
					response: { type: "Client", list: true },
					route: { method: "get", path: "/raw" },
					dependencies: { clients: "Clients" },
					implementation: {
						steps: [
							{ find: "clients.findMany", as: "clients" },
							{ return: "$clients" },
						],
					},
				},
			},
			commands: {
				Blog: { useCases: { clients: "ListClients", raw: "RawClients" } },
			},
		} as unknown as Spec;
		expect(validateSpec(input)).toEqual([]);
		const { files } = generateClient(input);
		const dir = await makeProject([...generate(input), ...files], SOURCES);
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const contracts = await import(join(dir, "src/client/contracts.ts"));
		await App.repositories.Clients.create({ meta: { a: ["s3cret"] }, pin: 7 });
		for (const [name, contract] of [
			["clients", contracts.ClientView],
			["raw", contracts.Client],
		]) {
			const [sent] = JSON.parse(
				JSON.stringify(await App.commands.Blog.run(name, {})),
			);
			expect(JSON.stringify(sent)).not.toContain("s3cret");
			expect(sent.meta).toEqual({ a: ["********"] });
			expect(contract.safeParse(sent).issues).toBeUndefined();
		}
	});

	test("checks what viewOf does of an expiry, a masked key of a view and a prototype key (#354)", () => {
		const issuesOf = (views: Record<string, unknown>) => {
			const base = spec(views) as unknown as Record<string, object>;
			return validateSpec({
				...base,
				entities: {
					...base.entities,
					Invite: {
						fields: { note: "string" },
						expires: { after: { days: 4 } },
					},
				},
			} as unknown as Spec).map(({ code, path }) => [code, path.join(".")]);
		};
		expect(
			issuesOf({ V: { of: "Invite", fields: { until: "$.expiresAt" } } }),
		).toEqual([]);
		expect(
			issuesOf({ V: { of: "Author", fields: { until: "$.expiresAt" } } }),
		).toEqual([["unknown_path", "views.V.fields.until"]]);
		const masked = (path: string) => ({
			P: {
				of: "Inner",
				fields: {
					x: {
						...LABEL,
						args: [path],
						params: { fields: { slug: "json" } },
					},
				},
			},
			Inner: {
				of: "Entry",
				fields: { mail: "$.author.email", author: "$.author", slug: "$.slug" },
			},
		});
		for (const path of ["$.mail", "$.author.email", "$.author", "$"]) {
			expect(issuesOf(masked(path))).toEqual([
				["invalid_view", "views.P.fields.x.args.0"],
			]);
		}
		expect(issuesOf(masked("$.slug"))).toEqual([]);
		for (const key of ["__proto__", "constructor", "prototype"]) {
			const fields = JSON.parse(`{ "${key}": "$.slug" }`);
			expect(issuesOf({ V: { of: "Entry", fields } })).toEqual([
				["reserved_key", `views.V.fields.${key}`],
			]);
		}
	});

	test("a literal in the shape of a view is data in the generated code too (#354)", async () => {
		const input = spec() as unknown as Record<string, Record<string, unknown>>;
		const data = { view: "AuthorView", of: "$.author" };
		(input.useCases as Record<string, unknown>).Data = {
			input: { fields: {} },
			response: { fields: { alone: "json", among: "json" } },
			implementation: {
				steps: [
					{
						return: { alone: { literal: data }, among: { literal: [data] } },
					},
				],
			},
		};
		const commands = input.commands as Record<
			string,
			{ useCases: Record<string, string> }
		>;
		(commands.Blog as { useCases: Record<string, string> }).useCases.data =
			"Data";
		const dir = await makeProject(generate(input as unknown as Spec), SOURCES);
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(await App.commands.Blog.run("data", {})).toEqual({
			alone: data,
			among: [data],
		});
	});

	test("two views that hold each other are a cycle (#354)", () => {
		const issues = validateSpec(
			spec({
				A: { of: "Entry", fields: { b: { view: "B", of: "$" } } },
				B: { of: "Entry", fields: { a: { view: "A", of: "$" } } },
			}),
		);
		expect(issues.map(({ code, path }) => [code, path[0]])).toEqual([
			["cycle", "views"],
		]);
	});
});
