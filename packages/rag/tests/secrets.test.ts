import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	environmentOf,
	propertyOf,
	useCaseOf,
} from "@afora/core";
import { chunksOf, type ProjectDescription } from "@afora/rag/experimental";
import { Type } from "typebox";

/** Every literal planted carries this mark; the names of the project do not. */
const MARK = "S3CR3T";

const field = (more: object = {}) => ({
	kind: "property",
	name: "string",
	optional: false,
	sensitive: false,
	unique: false,
	schema: {
		type: "string",
		default: `${MARK}-default`,
		examples: [`${MARK}-example`],
		const: `${MARK}-const`,
		pattern: `${MARK}-pattern`,
		title: `${MARK}-title`,
	},
	...more,
});

const hidden = field({
	sensitive: true,
	schema: { type: "string", enum: [`${MARK}-enum`], minLength: 3 },
});

const planted: ProjectDescription & Record<string, unknown> = {
	provider: { options: { url: `${MARK}-provider` } },
	environments: {
		Env: {
			fields: { JWT: field({ schema: { default: `${MARK}-env` } }) },
		},
	},
	properties: {
		Plain: field({
			lineage: { kind: "factory", factory: "x", args: { a: `${MARK}-arg` } },
		}),
		Hidden: hidden,
		Token: field({
			schema: { type: "string", enum: [`${MARK}-token`] },
		}),
	},
	blueprints: {
		Login: {
			fields: {
				secret: hidden,
				// sensitive on the entity, not on the property
				apiKey: { kind: "property", ref: "Token", optional: false },
			},
			presentation: { label: `${MARK}-label` },
			view: { of: "Account", fields: { a: { args: [`${MARK}-view`] } } },
		},
	},
	records: {
		Vault: { fields: {}, options: { sensitive: ["inner.pin"] } },
	},
	entities: {
		Account: {
			fields: {
				apiKey: { kind: "property", ref: "Token", optional: false },
				pin: field({
					schema: { type: "string", enum: [`${MARK}-pin`] },
				}),
				salt: field({ schema: { type: "string", enum: [`${MARK}-salt`] } }),
			},
			options: { sensitive: ["apiKey"], unique: [], change: [] },
			encrypted: ["salt"],
			derive: { apiKey: `${MARK}-derive` },
			formulas: [
				{
					name: "publishable",
					version: "1.0.0",
					options: { a: `${MARK}-formula` },
				},
			],
			plugins: [{ name: "p", sensitive: [], config: `${MARK}-plugin` }],
		},
	},
	repositories: {
		Accounts: { entity: "Account", provider: { url: `${MARK}-repo` } },
	},
	useCases: {
		Enter: {
			route: { method: "post", path: "/enter" },
			input: { apiKey: field({ schema: { enum: [`${MARK}-input`] } }) },
			response: {},
			presentation: { label: `${MARK}-presentation` },
			access: { required: true, context: { userId: `${MARK}-claim` } },
			live: { topics: [`${MARK}-topic`] },
			generic: {
				name: "create",
				repository: "Accounts",
				options: { url: `${MARK}-option` },
			},
			implementation: {
				kind: "steps",
				steps: [
					{ find: "Accounts.findById", args: [`${MARK}-args`], as: "a" },
					{
						ensure: "holds",
						value: `${MARK}-value`,
						other: `${MARK}-other`,
						error: "No",
						details: `${MARK}-details`,
					},
					{ ensure: { eq: ["a", `${MARK}-expr`] }, error: "No" },
					{ change: "a", key: "name", value: `${MARK}-change` },
					{ create: "Accounts", value: { find: `${MARK}-nested` } },
					{
						increment: "Accounts",
						id: `${MARK}-id`,
						by: { n: `${MARK}-by` },
						create: `${MARK}-seed`,
					},
					{
						patch: "Accounts",
						id: "$a",
						set: { name: `${MARK}-set` },
						where: { name: `${MARK}-where` },
					},
					{ call: "Enter", input: `${MARK}-call`, when: `${MARK}-when` },
					{
						cases: "$a.kind",
						of: { [`${MARK}-case`]: [{ return: `${MARK}-return` }] },
						default: [{ return: `${MARK}-default-case` }],
					},
					{
						each: `$${MARK}.list`,
						item: "one",
						steps: [{ enqueue: "mail", input: `${MARK}-job` }],
					},
					{ return: `${MARK}-final` },
				],
			},
		},
	},
	commands: {
		Do: {
			operations: {},
			events: { name: "outboxEvents", options: { a: `${MARK}-policy` } },
			resources: { Accounts: { path: "/a", names: { x: `${MARK}-n` } } },
		},
	},
	outputs: {
		Api: {
			commands: [],
			statuses: {},
			pipe: [
				{ kind: "sink", name: "hono", options: { auth: `${MARK}-stage` } },
			],
		},
	},
	services: {
		mail: { kind: "catalog", use: "smtp", options: { url: `${MARK}-smtp` } },
	},
	jobs: { mail: { run: "Enter", input: `${MARK}-jobinput` } },
	schedules: { n: { job: "mail", input: { a: `${MARK}-schedule` } } },
	subscriptions: {
		s: {
			on: "Account.created",
			run: "Enter",
			input: { a: `${MARK}-sub` },
			context: { a: `${MARK}-context` },
		},
	},
};

describe("chunksOf and the values of a project", () => {
	const chunks = chunksOf(planted);
	const textOf = (id: string) =>
		chunks.find((chunk) => chunk.id === id)?.text as string;

	test("says none of them, anywhere in a chunk (#396)", () => {
		const leaked = JSON.stringify(chunks).match(
			new RegExp(`[^"\\\\ ]*${MARK}[^"\\\\ ]*`, "g"),
		);
		expect(leaked).toBeNull();
		expect(chunks.length).toBeGreaterThan(10);
	});

	test("gives a sensitive key only its name, its type and `sensitive` (#396)", () => {
		expect(textOf("property:Hidden")).toBe(
			"name: Hidden\ntype: string\nsensitive: true",
		);
		// used by a sensitive key, so its members are not said either
		expect(textOf("property:Token")).toBe(
			"name: Token\ntype: string\nsensitive: true",
		);
		expect(textOf("blueprint:Login")).toContain(
			"field secret: string, sensitive",
		);
		expect(textOf("entity:Account")).toContain("field pin: string, sensitive");
		expect(textOf("entity:Account")).toContain("field salt: string, sensitive");
		expect(textOf("useCase:Enter")).toContain(
			"field input.apiKey: string, sensitive",
		);
	});

	test("keeps names and rules that are not values (#396)", () => {
		expect(textOf("service:mail")).toBe(
			"name: mail\ncatalog: smtp\noptions: url",
		);
		expect(textOf("output:Api")).toContain(
			"stage: sink hono with options auth",
		);
		expect(textOf("useCase:Enter")).toContain("step 1: find Accounts.findById");
	});

	test("says none of them for a running application (#396)", () => {
		const Code = propertyOf({
			name: "Code",
			schema: Type.String({ default: `${MARK}-d`, pattern: `${MARK}|a` }),
			sensitive: true,
		});
		const Kind = propertyOf({
			name: "Kind",
			schema: Type.Union([Type.Literal(`${MARK}-a`), Type.Literal("b")]),
		});
		const User = entityOf(
			blueprintOf((ctx) => ({ kind: Kind, plain: ctx.string })),
			{ sensitive: ["kind"] },
		);
		const Env = environmentOf(blueprintOf(() => ({ KEY: Code })));
		class Check extends useCaseOf({
			name: "Check",
			blueprint: blueprintOf(() => ({ kind: Kind, code: Code })),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		}) {
			override async execute() {
				return { ok: true };
			}
		}
		const App = applicationOf({
			name: "secrets",
			properties: { Code, Kind },
			entities: { User },
			environments: { Env },
			useCases: { Check },
		});
		expect(JSON.stringify(chunksOf(App.describe()))).not.toContain(MARK);
	});
});
