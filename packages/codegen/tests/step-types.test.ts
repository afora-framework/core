import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specGraphOf,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

type Json = Readonly<Record<string, unknown>>;

const RESPONSE = { fields: {} };
const DEPENDENCIES = {
	users: "Users",
	posts: "Posts",
	notes: "Notes",
	tickets: "Tickets",
	mail: "Mail",
	greeting: "Greeting",
};

/** A use case of `steps` for each of `cases`, over users and their posts. */
const shop = (cases: Readonly<Record<string, Json>>): Spec =>
	({
		version: 1,
		name: "shop",
		output: { dir: "src/domain" },
		provider: "inMemory",
		environments: {
			Mail: { fields: { FROM: "string", RETRIES: "integer" } },
		},
		properties: { Remark: { base: "text", optional: true } },
		blueprints: {
			Address: { fields: { zip: "string" } },
			SignUp: {
				fields: {
					name: "string",
					email: "email",
					password: "string",
					age: "integer",
					nickname: "string?",
					bio: { type: "string", clearable: true },
					address: "Address",
					tags: "string[]",
					status: { enum: ["draft", "live"] },
				},
			},
		},
		entities: {
			Ticket: {
				fields: {
					title: "string",
					number: { sequence: {} },
					remark: "Remark",
				},
			},
			Note: {
				fields: { userId: "string", text: "string", heading: "string" },
				derive: { heading: "text" },
			},
			User: {
				fields: {
					name: "string",
					email: "email",
					password: "string",
					nickname: "string?",
				},
				unique: ["email"],
				change: ["name", "nickname"],
			},
			Post: {
				fields: {
					title: "string",
					author: "User",
					views: "integer",
					status: { enum: ["draft", "live"] },
				},
				plugins: ["publishable"],
				change: ["title", "views", "status"],
			},
		},
		repositories: {
			Tickets: { entity: "Ticket", actions: ["findById", "findMany"] },
			Notes: {
				entity: "Note",
				actions: ["create", "findMany"],
				parents: { userId: { repository: "Users", onDelete: "cascade" } },
			},
			Users: {
				entity: "User",
				actions: [
					"findById",
					"findByEmail",
					"findMany",
					"findPage",
					"findCursor",
					"count",
					"exists",
					"create",
					"update",
					"delete",
				],
			},
			Posts: {
				entity: "Post",
				relations: ["Users"],
				actions: [
					"findById",
					"findMany",
					"findManyByAuthor",
					"create",
					"update",
					"patch",
					"increment",
				],
			},
		},
		exceptions: { Missing: { layer: "use-case", message: "Missing." } },
		useCases: {
			Greeting: {
				input: { fields: { name: "string" } },
				response: { fields: { text: "string", user: "User?" } },
				implementation: { steps: [{ return: { text: "$input.name" } }] },
			},
			...Object.fromEntries(
				Object.entries(cases).map(([name, useCase]) => [
					name,
					{
						input: "SignUp",
						response: RESPONSE,
						errors: ["Missing"],
						dependencies: DEPENDENCIES,
						...useCase,
					},
				]),
			),
		},
	}) as unknown as Spec;

const issuesIn = (useCase: Json) =>
	validateSpec(shop({ Case: useCase })).map(
		({ code, path }) => `${code}@${path.slice(4).join("/")}`,
	);
const issuesOf = (...steps: readonly unknown[]) =>
	issuesIn({ implementation: { steps } });

const done = { return: {} };
const found = { find: "users.findByEmail", args: ["$input.email"], as: "u" };
const there = { ensure: "exists", value: "$u", error: "Missing" };
const post = { find: "posts.findById", args: ["$input.name"], as: "p" };
const thePost = { ensure: "exists", value: "$p", error: "Missing" };
const values = { name: "a", email: "a@b.co", password: "p" };
const probe = (value: string) => ({
	ensure: "exists",
	value,
	error: "Missing",
});

/** A wrong case, where TypeScript reports it under `strictSteps` too. */
type Wrong = readonly [
	name: string,
	steps: readonly unknown[],
	issues: readonly string[],
	useCase?: Json,
];

/** The cases of `src/core/use-case/steps/strict.test.ts` and of `tests/type-perf` ("errors: strict steps"). */
const STRICT: readonly Wrong[] = [
	[
		"a key the input does not have",
		[{ ...found, args: ["$input.emial"] }, done],
		["unknown_key@0/args/0"],
	],
	[
		"a key a nested blueprint does not have",
		[{ ...found, args: ["$input.adress.zip"] }, done],
		["unknown_key@0/args/0"],
	],
	["a later name", [probe("$later"), done], ["unbound_reference@0/value"]],
	[
		"a key the result of a step does not have",
		[found, probe("$u.nope"), done],
		["unknown_key@1/value"],
	],
	[
		"no context",
		[probe("$context.tenant"), done],
		["invalid_reference@0/value"],
	],
	[
		"a variable the environment does not have",
		[probe("$env.mail.NOPE"), done],
		["unknown_key@0/value"],
	],
	[
		"a number for a text of a read",
		[{ ...found, args: ["$input.age"] }, done],
		["type_mismatch@0/args/0"],
	],
	[
		"a method a record does not have",
		[found, there, { invoke: "$u", method: "nope" }, done],
		["unknown_method@2/method"],
	],
	[
		"a key that is not a change key",
		[found, there, { change: "$u", key: "email", value: "$input.email" }, done],
		["invalid_change_key@2/key"],
	],
	[
		"a number for a text of a change",
		[found, there, { change: "$u", key: "name", value: "$input.age" }, done],
		["type_mismatch@2/value"],
	],
	[
		"a key a record does not take",
		[{ build: "User", values: { ...values, nope: 1 }, as: "b" }, done],
		["unknown_key@0/values/nope"],
	],
	[
		"a key a record needs",
		[{ build: "User", values: { name: "a", email: "a@b.co" }, as: "b" }, done],
		["type_mismatch@0/values"],
	],
	[
		"a value of another type for a key of a record",
		[
			{ build: "User", values: { ...values, name: "$input.age" }, as: "b" },
			done,
		],
		["type_mismatch@0/values/name"],
	],
	[
		"a value of another type for the input of a use case",
		[{ call: "greeting", input: { name: 1 } }, done],
		["type_mismatch@0/input/name"],
	],
	[
		"a field beside the options of a query",
		[{ find: "users.count", args: [{ email: "$input.email" }], as: "c" }, done],
		["unknown_query_option@0/args/0/email"],
	],
	[
		"a text for an entity of the response",
		[{ return: { user: "$input.name" } }],
		["type_mismatch@0/return/user"],
		{ response: { fields: { user: "User" } } },
	],
	[
		"a key the response needs",
		[found, there, { return: { user: "$u" } }],
		["type_mismatch@2/return"],
		{ response: { fields: { user: "User", label: "string" } } },
	],
	[
		"what may be missing where it is needed",
		[found, { return: { user: "$u" } }],
		["type_mismatch@1/return/user"],
		{ response: { fields: { user: "User" } } },
	],
	[
		"an optional input for a change without ifPresent",
		[
			found,
			there,
			{ change: "$u", key: "name", value: "$input.nickname" },
			done,
		],
		["type_mismatch@2/value"],
	],
];

/** What else a step gives, or takes. */
const MORE: readonly Wrong[] = [
	[
		"a path of a page",
		[
			{ find: "users.findPage", args: [{}], as: "page" },
			probe("$page.items.0.nope"),
			probe("$page.next"),
			done,
		],
		["unknown_key@1/value", "unknown_key@2/value"],
	],
	[
		"a path of an include",
		[
			{
				find: "users.findById",
				args: ["$input.name"],
				include: { notes: {} },
				as: "u",
			},
			there,
			probe("$u.name"),
			probe("$u.notes.0.nope"),
			done,
		],
		["unknown_key@2/value", "unknown_key@3/value"],
	],
	[
		"a path of the response of a use case",
		[
			{ call: "greeting", input: { name: "a" }, as: "g" },
			probe("$g.user.nope"),
			done,
		],
		["unknown_key@1/value"],
	],
	[
		"a path of a changed record and of a stored one",
		[
			found,
			there,
			{ change: "$u", key: "name", value: "b", as: "c" },
			{ update: "users", value: "$c", as: "s" },
			probe("$c.nope"),
			probe("$s.nope"),
			done,
		],
		["unknown_key@4/value", "unknown_key@5/value"],
	],
	[
		"a path of the item and of the list of an each",
		[
			{ find: "users.findMany", as: "all" },
			{
				each: "$all",
				item: "one",
				steps: [probe("$one.nope")],
				collect: "$one.name",
				as: "names",
			},
			probe("$names.0.x"),
			done,
		],
		["unknown_key@1/steps/0/value", "unknown_key@2/value"],
	],
	[
		"an each over what is not a list",
		[{ each: "$input.name", item: "one", steps: [probe("$one")] }, done],
		["type_mismatch@0/each"],
	],
	[
		"a text for a number of an increment and of a patch",
		[
			{ increment: "posts", id: "$input.age", by: { views: "$input.name" } },
			{ patch: "posts", id: "a", set: { title: 1 }, where: { views: "a" } },
			done,
		],
		[
			"type_mismatch@0/by/views",
			"type_mismatch@0/id",
			"type_mismatch@1/set/title",
			"type_mismatch@1/where/views",
		],
	],
	[
		"what a patch gives, which may be missing",
		[
			{ patch: "posts", id: "a", set: { title: "b" }, as: "p" },
			{ update: "posts", value: "$p" },
			done,
		],
		["type_mismatch@1/value"],
	],
	[
		"a text that may be none of an enum",
		[
			post,
			thePost,
			{ change: "$p", key: "status", value: "$input.name" },
			done,
		],
		["type_mismatch@2/value"],
	],
	[
		"a value of a query",
		[
			{
				find: "users.findMany",
				args: [{ where: { name: "$input.age" }, limit: "$input.name" }],
				as: "all",
			},
			done,
		],
		["type_mismatch@0/args/0/limit", "type_mismatch@0/args/0/where/name"],
	],
	[
		"a value computed",
		[
			found,
			there,
			{ change: "$u", key: "name", value: { expr: { gt: ["$input.age", 1] } } },
			{
				change: "$u",
				key: "name",
				value: { expr: { gt: ["$input.tags", 1] } },
			},
			done,
		],
		["type_mismatch@2/value", "type_mismatch@3/value/expr/gt/0"],
	],
	[
		"a key of a read that may be missing",
		[found, { return: { v: "$u.name" } }],
		["type_mismatch@1/return/v"],
		{ response: { fields: { v: "string" } } },
	],
	[
		"a boolean where an order is asked",
		[{ ensure: { gt: [true, 1] }, error: "Missing" }, done],
		["type_mismatch@0/ensure/gt/0"],
	],
	[
		"a coalesce of a text and a number",
		[
			found,
			there,
			{
				change: "$u",
				key: "name",
				value: { expr: { coalesce: ["$input.nickname", "$input.age"] } },
			},
			done,
		],
		["type_mismatch@2/value"],
	],
	[
		"a null among what an each collects",
		[
			{
				each: "$input.tags",
				item: "tag",
				steps: [{ find: "users.count" }],
				collect: "$input.bio",
				as: "all",
			},
			{ return: { v: "$all" } },
		],
		["type_mismatch@1/return/v"],
		{ response: { fields: { v: "string[]" } } },
	],
	[
		"a result that a when may skip",
		[
			{ ...found, find: "users.exists", args: [{}] },
			{
				create: "users",
				value: values,
				as: "c",
				when: { exists: "$input.nickname" },
			},
			{ update: "users", value: "$c" },
			done,
		],
		["type_mismatch@2/value"],
	],
	[
		"what the error of a catch has",
		[
			{
				try: [{ create: "users", value: values }],
				catch: [{ as: "e", steps: [probe("$e.message")] }],
			},
			done,
		],
		["unknown_key@0/catch/0/steps/0/value"],
	],
];

/** What TypeScript takes, and so does `check`. */
/** Each kind of key whose declaration says that it may be missing, and the type it has when it is there. */
const LACKING = [
	["a sequence", "number", "integer"],
	["a time stamp", "updatedAt", "dateTime"],
	["a property that is optional", "remark", "string"],
] as const;

const ticket = [
	{ find: "tickets.findById", args: ["$input.name"], as: "t" },
	{ ensure: "exists", value: "$t", error: "Missing" },
];

/** What proves that a key of each of `LACKING` is there. */
const FOUND = LACKING.flatMap(([kind, key, type]) => {
	const at = `$t.${key}`;
	const other = type === "integer" ? 1 : type === "string" ? "a" : "$now";
	const gives = (type: string) => ({ response: { fields: { v: type } } });
	const give = { return: { v: at } };
	return [
		[
			`${kind}, by ensure`,
			[...ticket, { ensure: "exists", value: at, error: "Missing" }, give],
			gives(type),
		],
		[
			`${kind}, by an exists`,
			[...ticket, { ensure: { exists: at }, error: "Missing" }, give],
			gives(type),
		],
		[
			`${kind}, by a coalesce`,
			[...ticket, { return: { v: { expr: { coalesce: [at, other] } } } }],
			gives(type),
		],
		[
			`${kind}, in present`,
			[
				...ticket,
				{ cases: at, present: [give], absent: [{ return: { v: other } }] },
			],
			gives(type),
		],
		[
			`${kind}, by a when`,
			[...ticket, { ...give, when: { exists: at } }, { return: { v: other } }],
			gives(type),
		],
		[
			`${kind}, once the absent returned`,
			[
				...ticket,
				{ return: { v: other }, when: { not: { exists: at } } },
				give,
			],
			gives(type),
		],
		[
			`${kind}, collected`,
			[
				{ find: "tickets.findMany", as: "all" },
				{
					each: "$all",
					item: "t",
					steps: [{ find: "users.count" }],
					collect: at,
					as: "found",
				},
				{ return: { v: "$found" } },
			],
			gives(`${type}[]`),
		],
	] as const;
});

const RIGHT: readonly (readonly [string, readonly unknown[], Json?])[] = [
	...FOUND,
	[
		"what exists beside another condition",
		[
			found,
			{
				update: "users",
				value: "$u",
				when: { and: [{ exists: "$u" }, { eq: ["$input.age", 1] }] },
			},
			{
				ensure: { and: [{ eq: ["$u.name", "a"] }, { exists: "$u" }] },
				error: "Missing",
			},
			{ update: "users", value: "$u" },
			done,
		],
	],
	[
		"what is there once absent returned, with no present",
		[
			found,
			{ cases: "$u", absent: [done] },
			{ update: "users", value: "$u" },
			done,
		],
	],
	[
		"what is there once absent returned",
		[
			found,
			{ cases: "$u", present: [], absent: [done] },
			{ update: "users", value: "$u" },
			done,
		],
	],
	[
		"what a step finds to exist",
		[
			found,
			{ update: "users", value: "$u", when: { exists: "$u" } },
			{ return: {}, when: { not: { exists: "$u" } } },
			{ update: "users", value: "$u" },
			done,
		],
	],
	[
		"what each case ends with",
		[
			found,
			{
				cases: "$u",
				present: [{ update: "users", value: "$u", as: "s" }],
				absent: [{ create: "users", value: values, as: "s" }],
			},
			{ return: { user: "$s", first: "$input.tags.0" } },
		],
		{ response: { fields: { user: "User", first: "string" } } },
	],
	[
		"an entity by its id, and an input by the entity",
		[
			found,
			there,
			{ find: "posts.findManyByAuthor", args: ["$u"], as: "a" },
			{ find: "posts.findManyByAuthor", args: ["$u.id"], as: "b" },
			{
				find: "posts.findMany",
				args: [{ where: { author: "$u.id", status: { in: ["live"] } } }],
				as: "c",
			},
			{
				create: "posts",
				value: { title: "t", author: "$u", views: 0, status: "$input.status" },
				as: "saved",
			},
			{ delete: "users", value: "$u.id" },
			probe("$saved.publishedAt"),
			done,
		],
	],
	[
		"an optional input for ifPresent, for an optional key and beside a default",
		[
			found,
			there,
			{ change: "$u", key: "name", value: "$input.nickname", ifPresent: true },
			{ change: "$u", key: "nickname", value: "$input.nickname" },
			{
				change: "$u",
				key: "name",
				value: { expr: { coalesce: ["$input.nickname", "$input.name"] } },
			},
			{ change: "$u", from: "$input", keys: ["name", "nickname"] },
			{
				change: "$u",
				key: "name",
				value: { expr: { concat: ["$input.name", "$input.age"] } },
			},
			done,
		],
	],
	[
		"a key the entity derives, given or not",
		[
			{ create: "notes", value: { userId: "u", text: "t" }, as: "n" },
			{
				create: "notes",
				value: { userId: "u", text: "t", heading: "$n.heading" },
			},
			probe("$n.heading"),
			done,
		],
	],
	[
		"a comparison with what may be missing",
		[
			{ ensure: { gt: ["$input.nickname", "a"] }, error: "Missing" },
			{ ensure: "atLeast", value: "$input.age", other: 18, error: "Missing" },
			done,
		],
	],
];

const label = (group: string, index: number) => `${group}${index}`;
const TOLD = [...STRICT, ...MORE];

/** The use case `name` as a person writes it: the same steps, in code. */
const written = (name: string, steps: readonly unknown[], useCase?: Json) => {
	const { fields } = (useCase?.response ?? RESPONSE) as { fields: Json };
	const response = Object.entries(fields).map(([key, type]) => {
		const [item = "", list] = String(type).split("[");
		const field = item === "User" ? item : `ctx.${item}`;
		return `${key}: ${list ? `ctx.listOf(${field})` : field}`;
	});
	return `export const ${name} = useCaseOf({
	name: "${name}",
	blueprint: SignUp,
	response: blueprintOf((ctx) => ({ ${response.join(", ")} })),
	dependencies: { users: Users, posts: Posts, notes: Notes, tickets: Tickets, mail: Mail, greeting: Greeting },
	errors: [Missing],
	strictSteps: true,
	steps: ${JSON.stringify(steps, null, "\t")
		.replaceAll('"build": "User"', '"build": User')
		.replaceAll('"error": "Missing"', '"error": Missing')},
});`;
};

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

describe("the types of the steps", () => {
	for (const [name, steps, issues, useCase] of STRICT) {
		test(`check reports what strictSteps does: ${name} (#295)`, () => {
			expect(issuesIn({ ...useCase, implementation: { steps } })).toEqual([
				...issues,
			]);
		});
	}
	for (const [name, steps, issues, useCase] of MORE) {
		test(`check knows what each step gives and takes: ${name} (#295)`, () => {
			expect(issuesIn({ ...useCase, implementation: { steps } })).toEqual([
				...issues,
			]);
		});
	}
	for (const [name, steps, useCase] of RIGHT) {
		test(`check takes what strictSteps does: ${name} (#295)`, () => {
			expect(issuesIn({ ...useCase, implementation: { steps } })).toEqual([]);
		});
	}

	test("the compiler tells the same cases apart under strictSteps (#295)", async () => {
		const dir = await makeProject(generate(shop({})), {
			"src/cases.ts": `import { blueprintOf, useCaseOf } from "@afora/core";
import { Greeting, Mail, Missing, Notes, Posts, SignUp, Tickets, User, Users } from "./domain";

${[
	...TOLD.map(([, steps, , useCase], index) =>
		written(label("Wrong", index), steps, useCase),
	),
	...RIGHT.map(([, steps, useCase], index) =>
		written(label("Right", index), steps, useCase),
	),
].join("\n")}
`,
		});
		projects.push(dir);
		const { output } = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		const lines = readFileSync(join(dir, "src/cases.ts"), "utf8").split("\n");
		const told = new Set(
			[...output.matchAll(/cases\.ts\((\d+),/g)].map(
				([, line]) =>
					/^export const (\w+)/.exec(
						lines
							.slice(0, Number(line))
							.findLast((text) => text.startsWith("export const ")) ?? "",
					)?.[1],
			),
		);
		expect([...told].sort()).toEqual(
			TOLD.map((_, index) => label("Wrong", index)).sort(),
		);
	}, 120_000);

	test("a second run of a function, and a core exception, are told how to be named (#295)", () => {
		const messages = (useCase: Json) =>
			validateSpec(shop({ Try: useCase })).map(({ message }) => message);
		expect(
			messages({ implementation: { steps: [RUN, { ...RUN, as: "s" }, done] } }),
		).toEqual([
			expect.stringContaining("not have to be the name of the function"),
		]);
		expect(
			messages({
				errors: [{ core: "RepositoryUniqueViolation" }],
				implementation: { steps: [done] },
			}),
		).toEqual([expect.stringContaining("a core exception by its name alone")]);
	});

	test("a null where a change could clear the key tells how (#295)", () => {
		const messages = (step: Json) =>
			validateSpec(
				shop({
					Try: { implementation: { steps: [found, there, step, done] } },
				}),
			).map(({ message }) => message);
		const [one, ...others] = messages({
			change: "$u",
			key: "nickname",
			value: "$input.bio",
		});
		expect(one).toContain('add "clear": "null"');
		expect(others).toEqual([]);
		expect(
			messages({
				change: "$u",
				key: "nickname",
				value: "$input.bio",
				clear: "null",
			}),
		).toEqual([]);
		// A required key is not one a change clears.
		expect(
			messages({ change: "$u", key: "name", value: "$input.bio" })[0],
		).toContain("ensure it exists first");
	});

	test("two families of nested blueprints are compared once each (#295)", () => {
		const depth = 14;
		const family = (side: string, last: string) =>
			Array.from({ length: depth }, (_, level) => {
				const type = level + 1 < depth ? `${side}${level + 1}` : last;
				return [
					`${side}${level}`,
					{ fields: { a: type, b: type, c: type, d: type } },
				];
			});
		const of = (last: string) => {
			const spec = shop({}) as unknown as Record<string, object>;
			return validateSpec({
				...spec,
				blueprints: {
					...spec.blueprints,
					...Object.fromEntries([
						...family("One", "string"),
						...family("Two", last),
					]),
				},
				useCases: {
					...spec.useCases,
					Deep: {
						input: { fields: { one: "One0" } },
						response: { fields: { two: "Two0" } },
						implementation: { steps: [{ return: { two: "$input.one" } }] },
					},
				},
			} as unknown as Spec).map(({ code }) => code);
		};
		expect(of("string")).toEqual([]);
		expect(of("integer")).toEqual(["type_mismatch"]);
	});

	test("a wrong path names the key it was likely meant to be (#295)", () => {
		const [issue] = validateSpec(
			shop({
				Case: { implementation: { steps: [found, probe("$u.emial"), done] } },
			}),
		);
		expect(issue).toMatchObject({
			code: "unknown_key",
			suggestion: "$u.email",
		});
	});

	test("what the spec does not tell is not reported (#295)", () => {
		expect(
			issuesOf(
				{ run: "opaque", fn: { import: "./x.ts#f" }, as: "r" },
				probe("$r.any.path"),
				{ update: "users", value: "$r" },
				found,
				there,
				{ invoke: "$u", method: "toJSON", as: "json" },
				probe("$json.any"),
				done,
			),
		).toEqual([]);
	});
});

const RUN = { run: "count", fn: { import: "../count#count" }, as: "r" };
const counted = {
	fields: { total: "integer", first: "User?", tags: "string[]" },
};

describe("the returns of a run step", () => {
	test("its paths and its type are checked (#295)", () => {
		const use = (returns: unknown, value: string) =>
			issuesOf({ ...RUN, returns }, probe(value), done);
		expect(use(counted, "$r.total")).toEqual([]);
		expect(use(counted, "$r.nope")).toEqual(["unknown_key@1/value"]);
		expect(use("User", "$r.nope")).toEqual(["unknown_key@1/value"]);
		expect(use("Address[]", "$r.0.nope")).toEqual(["unknown_key@1/value"]);
		expect(use("integer", "$r.x")).toEqual(["unknown_key@1/value"]);
		expect(
			issuesOf(
				{ ...RUN, returns: "integer" },
				{ ...found, args: ["$r"] },
				done,
			),
		).toEqual(["type_mismatch@1/args/0"]);
		expect(use("Nope", "$r")).toEqual(["unknown_type@0/returns/type"]);
		expect(issuesOf({ ...RUN, returns: 1 }, done)).toHaveLength(1);
	});

	test("its args are checked against params as they are when it runs (#295)", () => {
		const params = { fields: { name: "string", status: { enum: ["a", "b"] } } };
		const given = (...args: unknown[]) =>
			issuesOf({ ...RUN, params, args }, done);
		// A text may be one of the enum, and an optional one may be there.
		expect(given("$input.nickname", "$input.name")).toEqual([]);
		expect(given("$input.age", "c")).toEqual([
			"type_mismatch@0/args/0",
			"type_mismatch@0/args/1",
		]);
	});

	test("it is generated, type-checked, run, described and extracted back (#295)", async () => {
		const spec = shop({
			Count: {
				response: { fields: { total: "integer" } },
				implementation: {
					steps: [
						{
							...RUN,
							args: ["$input.age"],
							params: { fields: { age: "integer" } },
							returns: counted,
						},
						{
							run: "word",
							fn: { import: "../count#word" },
							returns: "string?",
							as: "w",
						},
						{
							run: "all",
							fn: { import: "../count#all" },
							returns: "Address[]",
							as: "l",
						},
						{ return: { total: "$r.total" } },
					],
				},
				dependencies: {},
			},
		});
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		const dir = await makeProject(generate(spec), {
			"src/count.ts": `export const count = (age: number) => ({ total: age > 90 ? 0.5 : age, tags: ["a"] });
export const word = (): string | undefined => undefined;
export const all = () => [{ zip: "1" }];
`,
		});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App, Count } = await import(join(dir, "src/domain/index.ts"));
		const input = {
			...values,
			age: 3,
			address: { zip: "1" },
			tags: [],
			status: "live",
		};
		expect(await new Count(input).execute()).toEqual({ total: 3 });
		expect(new Count({ ...input, age: 91 }).execute()).rejects.toMatchObject({
			name: "InvalidUseCaseStep",
			details: { code: "invalid_result" },
		});
		const extracted = normalizeSpec(
			extractSpec(App, {
				imports: Object.fromEntries(
					["count", "word", "all"].map((name) => [
						`useCases.Count.run.${name}`,
						`../count#${name}`,
					]),
				),
			}),
		);
		expect(extracted.useCases?.Count).toEqual(
			normalizeSpec(spec).useCases?.Count,
		);
	}, 120_000);

	test("the names it uses are in the graph (#295)", () => {
		const graph = JSON.stringify([
			...specGraphOf(
				shop({
					Case: {
						implementation: { steps: [{ ...RUN, returns: "Address[]" }, done] },
					},
				}),
			),
		]);
		expect(graph).toContain("returns");
	});
});
