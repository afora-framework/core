import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { jwtOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	compactSpec,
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

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const STAGES = {
	stages: [
		{
			name: "hono",
			module: resolve(import.meta.dir, "../../hono/src/index.ts"),
			export: "hono",
			kind: "sink" as const,
		},
	],
};
const SECRET = "AFORA_CODEGEN_TENANT_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";

const tenant = { context: "projectId" };

/** Entries of many projects: the header names the project, the token what the caller may do in each. */
const newsroom = {
	version: 1,
	name: "newsroom",
	output: { dir: "src/domain" },
	provider: "inMemory",
	exceptions: { MayNotPublish: { layer: "use-case", status: 403 } },
	entities: {
		Entry: { fields: { projectId: "string", title: "text" } },
	},
	repositories: {
		Entries: {
			entity: "Entry",
			actions: ["create", "findById", "findPage"],
			scope: { key: "projectId", context: "projectId" },
		},
	},
	useCases: {
		ListEntries: {
			generic: "list",
			repository: "Entries",
			route: { method: "get", path: "/entries" },
			access: { scopes: ["entries:read"], tenant },
		},
		CreateEntry: {
			generic: "create",
			repository: "Entries",
			route: { method: "post", path: "/entries", status: 201 },
			access: { scopes: ["entries:write"], tenant },
		},
		PublishEntry: {
			route: { method: "post", path: "/entries/published", status: 201 },
			access: { scopes: ["entries:write"], tenant },
			input: { fields: { title: "text" } },
			response: { fields: { entry: "Entry" } },
			context: { fields: { projectId: "slug" } },
			dependencies: { entries: "Entries" },
			errors: ["MayNotPublish"],
			implementation: {
				steps: [
					{
						ensure: "holds",
						value: "entries:publish",
						error: "MayNotPublish",
					},
					{
						create: "entries",
						value: { title: "$input.title" },
						as: "entry",
					},
					{ return: { entry: "$entry" } },
				],
			},
		},
	},
	commands: {
		Newsroom: {
			useCases: {
				list: "ListEntries",
				create: "CreateEntry",
				publish: "PublishEntry",
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Newsroom"],
			pipe: [
				{
					sink: "hono",
					options: {
						auth: { jwt: { secret: { env: SECRET }, tenants: "projects" } },
						context: { headers: { projectId: "x-project" } },
					},
				},
			],
		},
	},
} as unknown as Spec;

const edited = (edit: (spec: Any) => void): Spec => {
	const copy = structuredClone(newsroom) as Any;
	edit(copy);
	return copy;
};
const issuesOf = (spec: Spec) =>
	validateSpec(spec, {}, STAGES).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);

async function load() {
	const dir = await makeProject(generate(newsroom, {}, STAGES));
	projects.push(dir);
	const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
	return { dir, App };
}

describe("access per tenant in afora.json", () => {
	test("validates, generates, type-checks and round trips (#363)", async () => {
		expect(issuesOf(newsroom)).toEqual([]);
		expect(Value.Check(specSchema, newsroom)).toBe(true);
		const { dir, App } = await load();
		const { useCases } = App.describe();
		expect(useCases.ListEntries.access).toEqual({
			scopes: ["entries:read"],
			tenant,
		});
		const extracted = extractSpec(App);
		expect(compactSpec(normalizeSpec(extracted))).toEqual(
			compactSpec(normalizeSpec(newsroom)),
		);
		expect(generate(extracted, {}, STAGES)).toEqual(
			generate(newsroom, {}, STAGES),
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 60_000);

	test("over the hono sink, the project checked is the project read and written (#363)", async () => {
		const { App } = await load();
		const api = App.outputs.Api.build();
		const jwt = jwtOf({ secret: { env: SECRET } });
		const as =
			(token?: string) =>
			async (method: string, path: string, project?: string) => {
				const response: Response = await api.request(path, {
					method,
					headers: {
						"content-type": "application/json",
						...(token === undefined
							? {}
							: { authorization: `Bearer ${token}` }),
						...(project === undefined ? {} : { "x-project": project }),
					},
					...(method === "GET"
						? {}
						: { body: JSON.stringify({ title: "Hello" }) }),
				});
				return {
					status: response.status,
					body: (await response.json()) as Any,
				};
			};
		const ana = as(
			await jwt.sign({
				subject: "ana",
				claims: {
					projects: {
						news: ["entries:read", "entries:write", "entries:publish"],
						blog: ["entries:read", "entries:write"],
						docs: ["entries:read"],
					},
				},
			}),
		);
		const root = as(
			await jwt.sign({
				subject: "root",
				scopes: ["entries:read", "entries:write", "entries:publish"],
			}),
		);

		const made = await ana("POST", "/entries", "news");
		expect(made.status).toBe(201);
		expect(made.body.item.projectId).toBe("news");
		expect((await ana("POST", "/entries", "docs")).status).toBe(403);
		expect((await ana("POST", "/entries", "other")).status).toBe(403);
		expect((await ana("GET", "/entries", "docs")).body.total).toBe(0);
		expect((await ana("GET", "/entries", "news")).body.total).toBe(1);

		// The header as the context of the use case makes it: one value for both.
		const spelt = await ana("POST", "/entries/published", "News");
		expect(spelt.status).toBe(201);
		expect(spelt.body.entry.projectId).toBe("news");
		expect((await ana("GET", "/entries", "News")).status).toBe(403);

		// The scope a step asks for is held in one project, not in the other.
		expect((await ana("POST", "/entries/published", "news")).status).toBe(201);
		expect((await ana("POST", "/entries/published", "blog")).status).toBe(403);
		expect((await ana("GET", "/entries", "blog")).body.total).toBe(0);

		// Held everywhere: any project, and still one at a time.
		expect((await root("POST", "/entries/published", "other")).status).toBe(
			201,
		);
		expect((await root("GET", "/entries", "other")).body.total).toBe(1);

		for (const caller of [ana, root]) {
			expect((await caller("GET", "/entries")).status).toBe(403);
		}
		expect((await as()("GET", "/entries", "news")).status).toBe(401);
		const malformed = as(
			await jwt.sign({
				subject: "ana",
				claims: { projects: { news: "entries:read" } },
			}),
		);
		expect((await malformed("GET", "/entries", "news")).status).toBe(401);
	});

	test("the validator refuses what the core refuses (#363)", () => {
		const at = "useCases.PublishEntry.access";
		const withAccess = (access: unknown) =>
			issuesOf(
				edited((spec) => {
					spec.useCases.PublishEntry.access = access;
				}),
			);
		const scopes = ["entries:write"];
		expect(withAccess({ tenant })).toEqual([`invalid_access@${at}.tenant`]);
		expect(withAccess({ scopes: [], tenant })).toEqual([
			`invalid_access@${at}.tenant`,
		]);
		expect(withAccess({ scopes, tenant: "projectId" })).toEqual([
			`invalid_access@${at}.tenant`,
		]);
		expect(withAccess({ scopes, tenant: { ...tenant, input: "id" } })).toEqual([
			`invalid_access@${at}.tenant`,
		]);
		expect(withAccess({ scopes, tenant: { context: "nope" } })).toEqual([
			`invalid_access@${at}.tenant.context`,
		]);
		expect(withAccess({ public: true, tenant })).toEqual([
			`invalid_access@${at}`,
		]);

		const steps = "useCases.PublishEntry.implementation.steps.0";
		const withStep = (step: object) =>
			issuesOf(
				edited((spec) => {
					Object.assign(
						spec.useCases.PublishEntry.implementation.steps[0],
						step,
					);
				}),
			);
		expect(withStep({ value: 1 })).toEqual([`invalid_step@${steps}.value`]);
		expect(withStep({ other: "x" })).toEqual([`invalid_step@${steps}.other`]);
		expect(withStep({ value: "$input.title" })).toEqual([]);
	});

	test("a header may name the tenant when the access checks the caller in it (#363)", () => {
		const warned = (edit: (spec: Any) => void) =>
			specWarnings(edited(edit))
				.filter(({ code }) => code === "tenant_from_header")
				.map(({ path }) => path.at(-1));
		expect(warned(() => {})).toEqual([]);
		expect(
			warned((spec) => {
				spec.useCases.ListEntries.access = { scopes: ["entries:read"] };
			}),
		).toEqual(["list"]);
		expect(
			warned((spec) => {
				spec.useCases.ListEntries.access.tenant = { context: "other" };
			}),
		).toEqual(["list"]);
		expect(
			warned((spec) => {
				spec.useCases.ListEntries.access = { tenant };
			}),
		).toEqual(["list"]);
	});

	test("a step that asks for a scope needs an access that gives a caller (#363)", () => {
		const warned = (edit: (spec: Any) => void) =>
			specWarnings(edited(edit))
				.filter(({ code }) => code === "holds_without_caller")
				.map(({ path }) => path.join("."));
		const at = ["commands.Newsroom.useCases.publish"];
		const withAccess = (access?: unknown) => (spec: Any) => {
			if (access === undefined) delete spec.useCases.PublishEntry.access;
			else spec.useCases.PublishEntry.access = access;
		};
		expect(warned(() => {})).toEqual([]);
		expect(warned(withAccess({}))).toEqual([]);
		expect(warned(withAccess())).toEqual(at);
		expect(warned(withAccess({ public: true }))).toEqual(at);
		// Only what an output serves has a caller to give, and only its own steps count.
		expect(
			warned((spec) => {
				withAccess()(spec);
				delete spec.outputs;
			}),
		).toEqual([]);
		expect(
			warned((spec) => {
				withAccess()(spec);
				spec.useCases.PublishEntry.implementation.steps.shift();
			}),
		).toEqual([]);
	});

	test("asking what the caller holds is no check on a value that was read (#363)", () => {
		expect(
			specWarnings(
				edited((spec) => {
					spec.useCases.PublishEntry.implementation.steps.unshift({
						find: "entries.findPage",
						args: [{ limit: 1 }],
						as: "page",
					});
				}),
			).map(({ code }) => code),
		).toEqual([]);
	});
});
