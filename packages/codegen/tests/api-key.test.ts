import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	checkSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #642: `apiKeyCreate`, `apiKeyRevoke` and `auth.apiKey` in afora.json.

process.env.AFORA_CODEGEN_KEY_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const stages = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;

const STAGE = `import {
	compileRoutes,
	type HttpOptions,
	sinkOf,
} from "@afora/core/adapters";

type Answer = { status: number; body: any };

export const hono = sinkOf({
	name: "hono",
	build: (operations, options: HttpOptions, context) => {
		const { routes } = compileRoutes(operations, options, context, {
			source: "hono",
		});
		return {
			post: async (path: string, credential: string, body: object) => {
				const at = path.split("/");
				for (const route of routes) {
					const parts = route.path.split("/");
					const params: Record<string, string> = {};
					const matches =
						parts.length === at.length &&
						parts.every((part, index) => {
							if (!part.startsWith("{")) return part === at[index];
							params[part.slice(1, -1)] = at[index] as string;
							return true;
						});
					if (!matches) continue;
					const sent = await route.handle({
						native: undefined,
						param: (name) => params[name],
						query: () => ({}),
						header: (name) =>
							({
								authorization: "Bearer " + credential,
								"content-type": "application/json",
							})[name.toLowerCase()],
						text: async () => JSON.stringify(body),
						variable: () => undefined,
					});
					return { status: sent.status, body: JSON.parse(String(sent.body)) } as Answer;
				}
				throw new Error("no route");
			},
		};
	},
});
`;

const access = {
	scopes: ["keys:manage"],
	tenant: { context: "teamId" },
	context: { teamId: "claims.teamId" },
};

const spec: Spec = {
	version: 1,
	name: "programs",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		TeamKey: {
			fields: { name: "text", teamId: "string" },
			change: ["name"],
			plugins: ["apiKey"],
			versioned: true,
		},
	},
	repositories: {
		TeamKeys: {
			entity: "TeamKey",
			actions: ["findById", "create", "update"],
			scope: { key: "teamId", context: "teamId" },
		},
		AllKeys: { entity: "TeamKey", actions: ["findById"] },
	},
	useCases: {
		CreateKey: {
			generic: "apiKeyCreate",
			repository: "TeamKeys",
			options: {
				scopes: ["posts:read", "posts:write"],
				prefix: "acme_live",
				maxLife: { days: 90 },
			},
			access,
			route: { method: "post", path: "/keys", status: 201 },
		},
		RevokeKey: {
			generic: "apiKeyRevoke",
			repository: "TeamKeys",
			access,
			route: { method: "post", path: "/keys/{id}/revoke" },
		},
	},
	commands: {
		KeyRing: { useCases: { create: "CreateKey", revoke: "RevokeKey" } },
	},
	outputs: {
		Api: {
			commands: ["KeyRing"],
			pipe: [
				{
					sink: "hono",
					options: {
						auth: {
							jwt: {
								secret: { env: "AFORA_CODEGEN_KEY_SECRET" },
								tenants: "teams",
							},
							apiKey: { repository: "AllKeys", tenant: "teamId" },
						},
					},
				},
			],
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const draft = (change: (spec: Draft) => void): Draft => {
	const copy = JSON.parse(JSON.stringify(spec));
	change(copy);
	return copy;
};
const issuesOf = (value: unknown) =>
	validateSpec(value, {}, { stages }).map(
		(i) => `${i.code}@${i.path.join(".")}`,
	);

describe("API keys in afora.json (#642)", () => {
	test("is valid, and fits the schema (#642)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("derives the actions its repositories need (#642)", () => {
		const derived = draft((c) => {
			for (const repository of Object.values<Draft>(c.repositories)) {
				delete repository.actions;
			}
		});
		expect(issuesOf(derived)).toEqual([]);
		const { repositories } = normalizeSpec(derived);
		expect(repositories).toEqual(normalizeSpec(spec).repositories as never);
	});

	const CREATE = "useCases.CreateKey.options";
	const AUTH = "outputs.Api.pipe.0.options.auth.apiKey";
	test.each<[string, string, (c: Draft) => void]>([
		[
			"no scopes",
			`${CREATE}.scopes`,
			(c) => {
				delete c.useCases.CreateKey.options.scopes;
			},
		],
		[
			"a scope with a space",
			`${CREATE}.scopes`,
			(c) => {
				c.useCases.CreateKey.options.scopes = ["posts read"];
			},
		],
		[
			"a prefix that is no word",
			`${CREATE}.prefix`,
			(c) => {
				c.useCases.CreateKey.options.prefix = "acme-live";
			},
		],
		[
			"a life that is no duration",
			`${CREATE}.maxLife`,
			(c) => {
				c.useCases.CreateKey.options.maxLife = { weeks: 2 };
			},
		],
		[
			"a life under a second",
			`${CREATE}.maxLife`,
			(c) => {
				c.useCases.CreateKey.options.maxLife = { seconds: 0.5 };
			},
		],
		[
			"a life over 100 years",
			`${CREATE}.maxLife`,
			(c) => {
				c.useCases.CreateKey.options.maxLife = { days: 36_501 };
			},
		],
		[
			"a response whose entity has the name of the key",
			`${CREATE}.as`,
			(c) => {
				c.useCases.CreateKey.options.as = "key";
			},
		],
		[
			"an owner in the key that says who made it",
			`${CREATE}.owner`,
			(c) => {
				c.useCases.CreateKey.options.owner = {
					key: "createdBy",
					context: "by",
				};
			},
		],
		[
			"a value for who made the key",
			`${CREATE}.values`,
			(c) => {
				c.useCases.CreateKey.options.values = { createdBy: "ana" };
			},
		],
		[
			"a hook",
			`${CREATE}.before`,
			(c) => {
				c.useCases.CreateKey.options.before = { import: "./a.ts#a" };
			},
		],
		[
			"no access",
			CREATE,
			(c) => {
				delete c.useCases.CreateKey.access;
			},
		],
		[
			"a public access",
			CREATE,
			(c) => {
				c.useCases.CreateKey.access = { public: true };
			},
		],
		[
			"an entity that is not versioned",
			"useCases.RevokeKey.options",
			(c) => {
				delete c.entities.TeamKey.versioned;
			},
		],
		[
			"a tenant an update would change",
			CREATE,
			(c) => {
				c.entities.TeamKey.change = ["teamId"];
			},
		],
		[
			"the standard create",
			CREATE,
			(c) => {
				c.useCases.CreateKey.generic = "create";
				c.useCases.CreateKey.options = {};
			},
		],
		[
			"SEC-86: a register",
			CREATE,
			(c) => {
				c.entities.TeamKey.plugins = ["authenticatable", "apiKey"];
				c.repositories.TeamKeys.actions.push("findByEmail");
				c.useCases.CreateKey.generic = "register";
				c.useCases.CreateKey.options = {};
			},
		],
	])("refuses %s (#642)", (_name, at, change) => {
		expect(issuesOf(draft(change))).toContain(`invalid_generic_option@${at}`);
	});
	test("SEC-88: refuses in change what only its use cases write, with no use case of keys", () => {
		const spec = draft((c) => {
			c.entities.TeamKey.change = ["name", "scopes"];
		});
		expect(issuesOf(spec)).toContain(
			"plugin_conflict@entities.TeamKey.change.1",
		);
	});

	test.each<[string, string, (apiKey: Draft, c: Draft) => void]>([
		[
			"a repository with a scope",
			`${AUTH}.repository`,
			(apiKey) => {
				apiKey.repository = "TeamKeys";
			},
		],
		[
			"no tenant for keys that belong to one",
			`${AUTH}.tenant`,
			(apiKey) => {
				delete apiKey.tenant;
			},
		],
		[
			"a tenant that is no key of the entity",
			`${AUTH}.tenant`,
			(apiKey, c) => {
				apiKey.tenant = "team";
				delete c.repositories.TeamKeys.scope;
			},
		],
		[
			"SEC-88: a tenant an update would change",
			`${AUTH}.tenant`,
			(_apiKey, c) => {
				c.entities.TeamKey.change = ["teamId"];
				delete c.repositories.TeamKeys.scope;
			},
		],
		[
			"a tenant over a list",
			`${AUTH}.tenant`,
			(apiKey, c) => {
				c.entities.TeamKey.fields.teams = "string[]";
				apiKey.tenant = "teams";
				delete c.repositories.TeamKeys.scope;
			},
		],
		[
			"no repository",
			AUTH,
			(apiKey) => {
				delete apiKey.repository;
			},
		],
		[
			"an option it does not have",
			AUTH,
			(apiKey) => {
				apiKey.cookie = "key";
			},
		],
		[
			"a header that is no name",
			AUTH,
			(apiKey) => {
				apiKey.header = "x api key";
			},
		],
		[
			"an entity without the plugin",
			`${AUTH}.repository`,
			(apiKey, c) => {
				c.entities.Post = { fields: { title: "text" } };
				c.repositories.Posts = { entity: "Post", actions: ["findById"] };
				apiKey.repository = "Posts";
			},
		],
	])("refuses auth.apiKey with %s (#642)", (_name, at, change) => {
		const wrong = draft((c) =>
			change(c.outputs.Api.pipe[0].options.auth.apiKey, c),
		);
		expect(issuesOf(wrong)).toContain(`invalid_stage_options@${at}`);
	});

	test.each<[string, string, unknown]>([
		["a name in place of its options", ".apiKey", { apiKey: "AllKeys" }],
		["nothing in it", "", {}],
		[
			"a check and no jwt",
			"",
			{
				apiKey: { repository: "AllKeys", tenant: "teamId" },
				check: { repository: "AllKeys", versionFrom: "version" },
			},
		],
	])("refuses auth with %s (#642)", (_name, at, auth) => {
		const wrong = draft((c) => {
			c.outputs.Api.pipe[0].options.auth = auth;
		});
		expect(issuesOf(wrong)).toEqual([
			`invalid_stage_options@outputs.Api.pipe.0.options.auth${at}`,
		]);
	});

	test("leaves the auth of a sink that is not of the core to it (#642)", () => {
		const other = draft((c) => {
			c.outputs.Api.pipe = [{ sink: "own", options: { auth: { by: "x" } } }];
		});
		const own = { name: "own", module: "own", export: "own", kind: "sink" };
		expect(validateSpec(other, {}, { stages: [own as never] })).toEqual([]);
	});

	test("warns of a repository of auth.apiKey without findById (#642)", () => {
		const unread = draft((c) => {
			c.repositories.AllKeys.actions = ["count"];
		});
		const { warnings } = checkSpec(unread, {}, { stages });
		expect(
			warnings.map(({ code, path }) => [code, path.join(".")]),
		).toContainEqual(["auth_check_without_find_by_id", `${AUTH}.repository`]);
	});

	test("generates, runs, and extracts back unchanged (#642)", async () => {
		// A sink in the project: what a published one does, without its build.
		const local = [
			{ name: "hono", module: "../stage", export: "hono", kind: "sink" },
		] as const;
		const dir = await makeProject(generate(spec, {}, { stages: local }), {
			"src/stage.ts": STAGE,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { jwtOf } = await import("@afora/core/adapters");
		const token = await jwtOf({
			secret: process.env.AFORA_CODEGEN_KEY_SECRET as string,
		}).sign({
			subject: "ana",
			claims: { teamId: "a", teams: { a: ["keys:manage", "posts:read"] } },
		});
		const api = App.outputs.Api.build();
		const asked = { name: "ci", scopes: ["posts:read"] };
		const made = await api.post("/keys", token, asked);
		expect(made.status).toBe(201);
		expect(made.body.key).toStartWith("acme_live_");
		expect(made.body.item.teamId).toBe("a");
		// A key that lacks the scope is a 403, and a revoked one a 401.
		expect((await api.post("/keys", made.body.key, asked)).status).toBe(403);
		const path = `/keys/${made.body.item.id}/revoke`;
		expect((await api.post(path, token, {})).status).toBe(200);
		expect((await api.post("/keys", made.body.key, asked)).status).toBe(401);

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
		expect(JSON.stringify(App.describe())).not.toContain(made.body.key);
	}, 120_000);
});
