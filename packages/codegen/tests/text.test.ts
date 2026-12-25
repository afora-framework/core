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
	specWarnings,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

type Json = Record<string, unknown>;

/** Cities of an owner, searched by a list and by the `where` of a step. */
function atlas({
	where = { name: { startsWith: "$input.start" }, country: "BR" },
	list = { search: ["name", "nick"], where: ["country"] },
	repository = {},
	patch = {},
	include = {},
	extra = {},
}: {
	where?: Json;
	list?: Json;
	repository?: Json;
	patch?: Json;
	include?: Json;
	extra?: Json;
} = {}): Spec {
	return {
		version: 1,
		name: "atlas",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			City: {
				fields: {
					country: "string",
					name: "string",
					nick: "string?",
					size: "integer?",
					kind: { enum: ["a", "b"] },
					on: "date?",
					secret: "string?",
					tags: { type: "string", list: true, optional: true },
					...extra,
				},
				sensitive: ["secret"],
				change: ["name"],
				plugins: ["ownable"],
			},
			Street: { fields: { cityId: "string", name: "string" } },
		},
		repositories: {
			Cities: {
				entity: "City",
				actions: ["create", "findById", "findMany", "findPage", "patch"],
				text: ["name", "nick"],
				indexes: { byName: { where: ["country"], startsWith: "name" } },
				...repository,
			},
			Streets: {
				entity: "Street",
				actions: ["create", "findMany"],
				text: ["name"],
				parents: { cityId: { repository: "Cities", onDelete: "cascade" } },
			},
		},
		useCases: {
			AddCity: { generic: "create", repository: "Cities" },
			ListCities: { generic: "list", repository: "Cities", options: list },
			FindCities: {
				input: { fields: { start: "string", maybe: "string?", n: "integer" } },
				response: { fields: { cities: { type: "City", list: true } } },
				dependencies: { cities: "Cities" },
				implementation: {
					steps: [
						{ find: "cities.findMany", args: [{ where }], as: "found" },
						{ return: { cities: "$found" } },
					],
				},
			},
			Rename: {
				input: { fields: { id: "string" } },
				response: { fields: { done: "boolean" } },
				dependencies: { cities: "Cities", streets: "Streets" },
				implementation: {
					steps: [
						{
							patch: "cities",
							id: "$input.id",
							set: { name: "x" },
							where: patch,
							as: "renamed",
						},
						{
							find: "cities.findMany",
							args: [{}],
							include: {
								streets: { where: { name: { contains: "rua" }, ...include } },
							},
							as: "all",
						},
						{ return: { done: true } },
					],
				},
			},
		},
		commands: {
			Atlas: {
				useCases: {
					add: "AddCity",
					list: "ListCities",
					find: "FindCities",
					rename: "Rename",
				},
			},
		},
	} as unknown as Spec;
}

const told = (spec: Spec) =>
	validateSpec(spec).map(
		({ path, code, message }) => [path.join("."), code, message] as const,
	);

describe("text without case and accents in a spec", () => {
	test("validates and fits the schema (#660)", () => {
		expect(validateSpec(atlas())).toEqual([]);
		expect(Value.Check(specSchema, atlas())).toBe(true);
		expect(
			catalog().useCases.find(({ name }) => name === "list")?.options,
		).toContain("search");
	});

	test("generates, type-checks, runs and is extracted back unchanged (#660)", async () => {
		const spec = atlas({
			where: {
				or: [
					{ name: { startsWith: "$input.start" } },
					{ nick: { contains: "$input.start", exact: true } },
				],
			},
		});
		expect(validateSpec(spec)).toEqual([]);
		const files = generate(spec);
		expect(files.map(({ contents }) => contents).join("\n")).toContain(
			'text: ["name", "nick"]',
		);
		const dir = await makeProject(files);
		projects.push(dir);
		expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Atlas } = App.commands;
		for (const [name, nick] of [
			["São Paulo", "Sampa"],
			["Santos", "são"],
			["Rio", undefined],
		])
			await Atlas.run("add", {
				country: "BR",
				name,
				nick,
				kind: "a",
				ownerId: "0190a6a0-0000-7000-8000-00000000000a",
			});
		const namesOf = (found: readonly { name: string }[]) =>
			found.map(({ name }) => name).sort();
		const list = async (q: string) =>
			namesOf((await Atlas.run("list", { country: "BR", q })).items);
		const find = async (start: string) =>
			namesOf((await Atlas.run("find", { start, n: 1 })).cities);
		expect(await list("SAO")).toEqual(["Santos", "São Paulo"]);
		expect(await list(" ")).toEqual(["Rio", "Santos", "São Paulo"]);
		expect(await find("sao")).toEqual(["São Paulo"]);
		expect(await find("são")).toEqual(["Santos", "São Paulo"]);
		await expect(find("")).rejects.toMatchObject({
			name: "InvalidUseCaseInput",
		});
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
		expect(generate(extractSpec(App))).toEqual(files);
	}, 60_000);

	test("a spec without it is generated without it (#660)", () => {
		const spec = atlas({ where: {}, list: {}, include: { name: "a" } });
		const { Cities, Streets } = spec.repositories as unknown as Record<
			string,
			Json
		>;
		const plain = {
			...spec,
			repositories: {
				Cities: { ...Cities, text: undefined, indexes: undefined },
				Streets: { ...Streets, text: undefined },
			},
		} as unknown as Spec;
		const code = generate(plain)
			.map(({ contents }) => contents)
			.join("\n");
		expect(code).not.toContain("text:");
		expect(code).not.toContain("startsWith");
	});

	test("the table of an entity has the text of all its repositories (#660)", () => {
		const spec = atlas({ where: {}, list: {} });
		const drizzle = {
			...spec,
			provider: {
				use: "drizzle",
				options: { db: { import: "./db.ts#db" } },
			},
			repositories: {
				...spec.repositories,
				Nicks: { entity: "City", actions: ["count"], text: ["country"] },
			},
		} as unknown as Spec;
		const providers = [
			{
				name: "drizzle",
				module: "@afora/drizzle",
				export: "drizzleProvider",
				tables: { export: "drizzleTableOf", dialect: "postgres" as const },
			},
		];
		const schema = generate(drizzle, {}, { providers }).find(({ path }) =>
			path.endsWith("schema.ts"),
		)?.contents;
		expect(schema).toContain('text: ["name", "nick", "country"]');
		expect(schema).toContain('startsWith: "name"');
	});

	test("the text of a repository and its indexes say what is wrong (#660)", () => {
		const index = (a: Json) => ({ indexes: { a } });
		for (const [repository, path, code, message] of [
			[{ text: "name", indexes: {} }, "text", "invalid_option", "a list"],
			[{ text: ["nope"], indexes: {} }, "text.0", "unknown_key", "nope"],
			[
				{ text: ["name", "name"], indexes: {} },
				"text.1",
				"invalid_option",
				"twice",
			],
			[
				{ text: ["secret"], indexes: {} },
				"text.0",
				"invalid_option",
				"sensitive",
			],
			...["size", "kind", "on", "tags"].map(
				(key) =>
					[
						{ text: [key], indexes: {} },
						"text.0",
						"invalid_option",
						"does not hold a text",
					] as const,
			),
			[
				index({ where: [], startsWith: "country" }),
				"indexes.a.startsWith",
				"invalid_index",
				'not in the "text"',
			],
			[
				index({ where: [], startsWith: "name", orderBy: "name" }),
				"indexes.a.startsWith",
				"invalid_index",
				"not both",
			],
			[
				index({ where: [], startsWith: "nope" }),
				"indexes.a.startsWith",
				"unknown_index_key",
				"nope",
			],
		] as const) {
			expect(told(atlas({ repository, where: {}, list: {} }))).toContainEqual([
				`repositories.Cities.${path}`,
				code,
				expect.stringContaining(message),
			] as never);
		}
	});

	test("a where says what is wrong, and where (#660)", () => {
		const at = "useCases.FindCities.implementation.steps.0.args.0.where";
		for (const [where, path, message, code = "invalid_where"] of [
			[{ country: { contains: "a" } }, "country", 'in the "text" of "Cities"'],
			[{ or: [{ country: { contains: "a" } }] }, "or.0.country", '"text"'],
			[{ secret: { contains: "a", exact: true } }, "secret", "sensitive"],
			[{ size: { contains: "a" } }, "size", "does not hold a text"],
			[{ kind: { startsWith: "a" } }, "kind", "does not hold a text"],
			[{ name: { exact: true } }, "name.exact", "goes with"],
			[{ name: { contains: "a", exact: "$input.n" } }, "name.exact", "true"],
			[
				{ name: { startsWith: "b", contains: "a" } },
				"name.contains",
				"no other operator",
			],
			[{ name: { contains: "a", gt: "b" } }, "name.gt", "no other operator"],
			[{ name: { contains: "" } }, "name.contains", "not empty"],
			[{ name: { contains: "\u0301" } }, "name.contains", "accents"],
			[{ name: { contains: "a".repeat(201) } }, "name.contains", "200"],
			[{ name: { contains: 1 } }, "name.contains", "", "type_mismatch"],
			[
				{ name: { contains: "$input.n" } },
				"name.contains",
				"",
				"type_mismatch",
			],
		] as const) {
			expect(told(atlas({ where }))).toContainEqual([
				`${at}.${path}`,
				code,
				expect.stringContaining(message),
			] as never);
		}
		for (const where of [
			{ country: { contains: "a", exact: true } },
			{ name: { contains: "%" } },
			{ nick: { startsWith: "$input.maybe" } },
		])
			expect(told(atlas({ where }))).toEqual([]);
		expect(told(atlas({ patch: { name: { contains: "a" } } }))).toEqual([
			[
				"useCases.Rename.implementation.steps.0.where.name",
				"invalid_where",
				expect.stringContaining("where of a patch"),
			] as never,
		]);
		expect(
			told(atlas({ include: { name: { contains: "" } } })).map(([p]) => p),
		).toEqual([
			"useCases.Rename.implementation.steps.1.include.streets.where.name.contains",
		]);
	});

	test("search says what is wrong (#660)", () => {
		const repository = {
			scope: { key: "country", context: "country" },
			indexes: {},
		};
		const path = "useCases.ListCities.options.search";
		for (const [given, message] of [
			[{ list: { search: "name" } }, "a list of keys"],
			[{ list: { search: [] } }, "a list of keys"],
			[{ list: { search: ["name", "name"] } }, "twice"],
			[{ list: { search: ["secret"] } }, "sensitive"],
			[{ list: { search: ["country"] } }, 'not in the "text"'],
			[{ list: { search: ["name"], where: ["name"] } }, 'in "where"'],
			[
				{ list: { search: ["ownerId"], owner: { context: "userId" } } },
				'key of "owner"',
			],
			[{ list: { search: ["country"] }, repository }, "scope key"],
			[
				{ list: { search: ["name"], filter: ["q"] }, extra: { q: "string?" } },
				'input of "search"',
			],
			[
				{ list: { search: ["name", "nick"] }, extra: { or: "string?" } },
				'named "or"',
			],
		] as const) {
			const issues = told(atlas({ where: {}, ...given } as never));
			expect(issues.filter(([at]) => at === path)).toContainEqual([
				path,
				"invalid_generic_option",
				expect.stringContaining(message),
			] as never);
		}
	});

	test("warns of a text the caller may leave out (#660)", () => {
		const warnings = specWarnings(
			atlas({ where: { name: { contains: "$input.maybe" } } }),
		).filter(({ code }) => code === "optional_bound");
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.message).toContain('"search": ["name"]');
	});

	test("warns of a search that nothing narrows (#660)", () => {
		const warned = (given: Parameters<typeof atlas>[0]) =>
			specWarnings(atlas(given))
				.filter(({ code }) => code === "search_reads_all")
				.map(({ path }) => path.join("."));
		const search = ["name"];
		expect(warned({ list: { search } })).toEqual([
			"useCases.ListCities.options.search",
		]);
		for (const given of [
			{ list: {} },
			{ list: { search, where: ["country"] } },
			{ list: { search, owner: { context: "userId" } } },
			{
				list: { search },
				repository: { scope: { key: "country", context: "country" } },
			},
		])
			expect(warned(given)).toEqual([]);
	});
});
