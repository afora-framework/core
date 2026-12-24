import { describe, expect, test } from "bun:test";
import {
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	httpOptionsIssue,
	jwtOf,
	sinkOf,
} from "../../adapters";
import { apiKeyOriginOf } from "../../core/auth/api-key";
import { apiKeysOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	Email,
	entityOf,
	Forbidden,
	Id,
	Integer,
	idOf,
	inMemoryProvider,
	memoryTracer,
	outputOf,
	type Principal,
	repositoryOf,
	StdUseCases,
	StringProperty,
	Unauthenticated,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";

// #642: keys for the programs of a customer. A key is a way in, so each way
// it could say more than it should, or live longer, has its own test.

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_API_KEY_TEST_SECRET" } as const;
process.env[named.env] = secret;
const ctx = StdUseCases.context;
const FORM = /^acme_live_[\w-]{43}_[0-9a-f-]{36}$/;

class Key extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		name: "Key",
		versioned: true,
		change: ["name"],
		plugins: (ctx) => [ctx.apiKey],
	},
) {}

class TeamKey extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, teamId: ctx.string })),
	{
		name: "TeamKey",
		versioned: true,
		change: ["name"],
		plugins: (ctx) => [ctx.apiKey],
	},
) {}

const actions = ["create", "findById", "findPage", "update"] as const;

const access = { scopes: ["keys:write"] } as const;

/** What an operation saw of who called it. */
class Who extends useCaseOf({
	name: "Who",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ subject: ctx.string })),
	context: blueprintOf((ctx) => ({ subject: ctx.string })),
	route: { method: "get", path: "/who" },
	access: { scopes: ["posts:read"], context: { subject: "subject" } },
	limits: [{ per: "subject", max: 3, window: { hours: 1 } }],
}) {
	override async execute() {
		return { subject: this.context.subject };
	}
}

/** Reads in the tenant `x-team` names, or in that of the caller. */
class TeamWho extends useCaseOf({
	name: "TeamWho",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ teamId: ctx.string })),
	context: blueprintOf((ctx) => ({ teamId: ctx.string })),
	route: { method: "get", path: "/named" },
	access: { scopes: ["posts:read"], tenant: { context: "teamId" } },
}) {
	override async execute() {
		return { teamId: this.context.teamId };
	}
}
class OwnTeamWho extends useCaseOf({
	name: "OwnTeamWho",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ teamId: ctx.string })),
	context: blueprintOf((ctx) => ({ teamId: ctx.string })),
	route: { method: "get", path: "/own" },
	access: {
		scopes: ["posts:read"],
		tenant: { context: "teamId" },
		context: { teamId: "claims.teamId" },
	},
}) {
	override async execute() {
		return { teamId: this.context.teamId };
	}
}

type Served = Parameters<typeof compileRoutes>;
/** Gives what the application serves the output with, as a sink gets it. */
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

interface Given {
	readonly auth?: HttpOptions["auth"];
	readonly provider?: ReturnType<typeof inMemoryProvider>;
}

function build(given: Given = {}) {
	const auth = given.auth ?? {
		jwt: { secret: named },
		apiKey: { repository: "Keys" },
	};
	const clock = manualClock("2027-01-01T09:00:00Z");
	const logs: unknown[] = [];
	const tracer = memoryTracer();
	const Keys = repositoryOf({ entity: Key, actions });
	const TeamKeys = repositoryOf({
		entity: TeamKey,
		actions,
		scope: { key: "teamId", context: "teamId" },
	});
	const AllTeamKeys = repositoryOf({
		entity: TeamKey,
		actions: ["findById"],
	});
	const Access = commandOf({
		name: "Access",
		useCases: (ctx) => ({
			create: ctx.apiKeyCreate(Keys, {
				access,
				prefix: "acme_live",
				scopes: ["posts:read", "posts:write"],
				maxLife: { days: 90 },
				route: { method: "post", path: "/keys", status: 201 },
			}),
			revoke: ctx.apiKeyRevoke(Keys, {
				access,
				route: { method: "post", path: "/keys/revoke" },
			}),
			list: ctx.list(Keys, {
				access,
				route: { method: "get", path: "/keys/all" },
			}),
			who: Who,
		}),
	});
	const tenant = {
		scopes: ["keys:write"],
		tenant: { context: "teamId" },
		context: { teamId: "claims.teamId" },
	} as const;
	const Team = commandOf({
		name: "Team",
		useCases: (ctx) => ({
			create: ctx.apiKeyCreate(TeamKeys, {
				name: "CreateTeamKey",
				access: tenant,
				scopes: ["posts:read"],
				route: { method: "post", path: "/team-keys" },
			}),
			revoke: ctx.apiKeyRevoke(TeamKeys, {
				name: "RevokeTeamKey",
				access: tenant,
				route: { method: "post", path: "/team-keys/revoke" },
			}),
		}),
	});
	const Reading = commandOf({
		name: "Reading",
		useCases: { named: TeamWho, own: OwnTeamWho },
	});
	const App = applicationOf({
		name: "keys",
		provider: given.provider ?? inMemoryProvider(),
		entities: { Key, TeamKey },
		repositories: { Keys, TeamKeys, AllTeamKeys },
		commands: { Access, Team, Reading },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Access, Team, Reading],
				pipe: [capture({ auth })],
			}),
		},
		runtime: { clock },
		log: {
			level: "debug",
			providers: [{ write: (entry) => void logs.push(entry) }],
		},
		trace: tracer,
	});
	const served = App.outputs.Api.build();
	const table = compileRoutes(
		served.operations,
		{
			auth,
			docs: { path: "/openapi.json", info: { title: "x", version: "1" } },
			context: { headers: { teamId: "x-team" } },
		},
		served.context,
		{ source: "test" },
	);
	const call = async (
		path: string,
		headers: Record<string, string> = {},
		body: unknown = {},
	) => {
		const route = table.routes.find((entry) => entry.path === path);
		if (!route) throw new Error(path);
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				headers[name] ??
				(name === "content-type" ? "application/json" : undefined),
			text: () => JSON.stringify(body),
		};
		const result = await route.handle(request);
		return { ...result, json: JSON.parse(result.body ?? "null") };
	};
	return { App, call, clock, logs, tracer, table };
}

type Built = ReturnType<typeof build>;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
// Signed at the time of the machine, and read at the time of the application.
const signed = (
	scopes: readonly string[],
	claims: Principal["claims"] = {},
	subject = "ana",
) =>
	jwtOf({ secret }).sign({ subject, scopes, claims }, { expiresIn: 2 ** 31 });
const holder = async () => bearer(await signed(["keys:write", "posts:read"]));
const make = async (app: Built, body: object) =>
	app.call("/keys", await holder(), {
		name: "ci",
		scopes: ["posts:read"],
		...body,
	});
const revoke = async (app: Built, id: string) =>
	app.call("/keys/revoke", await holder(), { id });

/** An application with one key that reads posts. */
async function withKey(given?: Given) {
	const app = build(given);
	const made = await make(app, {});
	return {
		...app,
		made,
		key: made.json.key as string,
		id: made.json.item.id as string,
	};
}

const failed = (error: unknown) => error;
const why = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		const { message, details } = error as Error & { details?: unknown };
		return JSON.stringify([message, details]);
	}
	return "nothing thrown";
};

describe("apiKeyCreate", () => {
	test("answers the key once, beside its entity, whose digest is masked (#642)", async () => {
		const app = await withKey();
		expect(app.made.status).toBe(201);
		expect(app.key).toMatch(FORM);
		expect(app.made.json.item).toMatchObject({
			name: "ci",
			prefix: app.key.slice(0, 16),
			scopes: ["posts:read"],
			createdBy: "ana",
		});
		const listed = await app.call("/keys/all", await holder());
		expect(listed.json.items).toHaveLength(1);
		expect(listed.body).not.toContain(app.key);
		const [row] = (await app.App.repositories.Keys.findPage({})).items;
		expect(row?.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(listed.body).not.toContain(row?.digest as string);
		expect(app.made.body).not.toContain(row?.digest as string);
	});

	test("the key is in no log, trace, description or stored value (#642)", async () => {
		const app = await withKey();
		await app.call("/who", bearer(app.key));
		const [row] = (await app.App.repositories.Keys.findPage({})).items;
		const seen = JSON.stringify([
			app.logs,
			app.tracer,
			app.App.describe(),
			{ ...row?.toJSON(), digest: row?.digest },
		]);
		expect(seen).toContain("acme_live");
		expect(seen).not.toContain(app.key);
		expect(seen).not.toContain(app.key.slice(16, 53));
	});

	test("refuses a scope its caller does not hold (#642)", async () => {
		const app = build();
		const refused = await make(app, { scopes: ["posts:read", "posts:write"] });
		expect(refused.status).toBe(403);
		expect((await app.App.repositories.Keys.findPage({})).total).toBe(0);
	});

	test("refuses a scope its option does not list, and an empty list (#642)", async () => {
		const app = build();
		for (const scopes of [["keys:write"], []]) {
			expect((await make(app, { scopes })).status).toBe(400);
		}
	});

	test("refuses a key that asks for another (#642)", async () => {
		const Keys = repositoryOf({ entity: Key, actions });
		const Own = commandOf({
			name: "Own",
			useCases: {
				create: ctx.apiKeyCreate(Keys, { access, scopes: ["keys:write"] }),
			},
		});
		const [operation] = outputOf({ name: "Api", commands: [Own] }).operations;
		const as = async (subject: string) =>
			operation
				?.invoke(
					{ name: "x", scopes: ["keys:write"] },
					{ principal: { subject, scopes: ["keys:write"] } },
				)
				.catch(failed);
		const error = await as("apiKey:1");
		expect(error).toBeInstanceOf(Forbidden);
		expect((error as { details?: unknown }).details).toMatchObject({
			reason: "apiKey",
		});
		expect(await as("ana")).toMatchObject({ key: expect.any(String) });
	});

	test("refuses a call with nobody whose scopes a key could have (#642)", async () => {
		const Keys = repositoryOf({ entity: Key, actions });
		const Create = ctx.apiKeyCreate(Keys, { access, scopes: ["posts:read"] });
		expect(
			await Create.run({ name: "x", scopes: ["posts:read"] }).catch(failed),
		).toBeInstanceOf(Unauthenticated);
	});

	test("a key lives its maxLife at most, and never starts expired (#642)", async () => {
		const app = build();
		const end = async (expiresAt?: string) =>
			(await make(app, { expiresAt })).json.item?.expiresAt;
		expect(await end()).toBe("2027-04-01T09:00:00.000Z");
		expect(await end("2027-02-01T00:00:00.000Z")).toBe(
			"2027-02-01T00:00:00.000Z",
		);
		for (const expiresAt of [
			"2027-04-02T00:00:00.000Z",
			"2026-12-31T00:00:00.000Z",
		]) {
			const refused = await make(app, { expiresAt });
			expect(refused.status).toBe(400);
			expect(refused.json.issues[0].path).toEqual(["expiresAt"]);
		}
	});

	test("takes no key it gives itself from the input (#642)", async () => {
		const app = build();
		for (const key of ["digest", "prefix", "createdBy", "revokedAt"]) {
			expect([key, (await make(app, { [key]: "x" })).status]).toEqual([
				key,
				400,
			]);
		}
	});

	test("is refused where the key could leak or grow (#642)", () => {
		const Keys = repositoryOf({ entity: Key, actions });
		const scopes = ["posts:read"];
		const refusal = (options: object, repository: unknown = Keys) =>
			why(() => ctx.apiKeyCreate(repository as never, options as never));
		for (const [options, said] of [
			[{ access, scopes, idempotent: true }, "cannot be idempotent"],
			[{ scopes }, "needs an access"],
			[{ scopes, access: { public: true } }, "needs an access"],
			[{ access }, "option scopes"],
			[{ access, scopes: ["a b"] }, "option scopes"],
			[{ access, scopes, prefix: "a-b" }, "option prefix"],
			[{ access, scopes, maxLife: { days: 0 } }, "option maxLife"],
			[{ access, scopes, omit: ["expiresAt"] }, "omit names"],
			[{ access, scopes, values: { createdBy: "x" } }, "values names"],
			[{ access, scopes, before: () => undefined }, "before"],
			[{ access, scopes, maxLife: { days: 36_501 } }, "100 years"],
			[{ access, scopes, as: "key" }, "as cannot be"],
			[
				{
					scopes,
					access: { context: { by: "subject" } },
					owner: { key: "createdBy", context: "by" },
				},
				"is one the use case gives",
			],
		] as const) {
			expect(refusal(options)).toContain(said);
		}
		const loose = (options: object) =>
			repositoryOf({
				entity: entityOf(
					blueprintOf((ctx) => ({ name: ctx.string })),
					{ name: "Loose", plugins: (ctx) => [ctx.apiKey], ...options },
				),
				actions,
			});
		expect(refusal({ access, scopes }, loose({}))).toContain("versioned");
	});

	test("the standard create does not make a key (#642)", () => {
		const Keys = repositoryOf({ entity: Key, actions });
		expect(why(() => ctx.create(Keys))).toContain("use apiKeyCreate");
	});

	test("SEC-86: nor does register", () => {
		const Bots = repositoryOf({
			entity: entityOf(
				blueprintOf((ctx) => ({ name: ctx.string })),
				{
					name: "Bot",
					versioned: true,
					plugins: (ctx) => [ctx.authenticatable, ctx.apiKey],
				},
			),
			actions: ["create", "findById", "findByEmail", "update"],
		});
		expect(why(() => ctx.register(Bots))).toContain("use apiKeyCreate");
	});
});

describe("apiKeyRevoke", () => {
	test("stops the key on the next request, and keeps the first date (#642)", async () => {
		const app = await withKey();
		expect((await app.call("/who", bearer(app.key))).status).toBe(200);
		const first = "2027-01-01T09:00:00.000Z";
		expect((await revoke(app, app.id)).json.item.revokedAt).toBe(first);
		app.clock.advance(60_000);
		expect((await revoke(app, app.id)).json.item.revokedAt).toBe(first);
		expect((await app.call("/who", bearer(app.key))).status).toBe(401);
	});

	test("a write that read the key before does not give it back (#642)", async () => {
		const app = await withKey();
		const { Keys } = app.App.repositories;
		const stale = await Keys.findById(app.id);
		await revoke(app, app.id);
		stale?.change.name("renamed");
		const written = await Keys.update(stale as never).catch(failed);
		expect((written as Error).name).toBe("RepositoryConcurrencyConflict");
		expect((await app.call("/who", bearer(app.key))).status).toBe(401);
	});

	test("revokes over a write that came first (#642)", async () => {
		const base = inMemoryProvider();
		let first: (() => Promise<unknown>) | undefined;
		const provider = {
			...base,
			update: async (...args: Parameters<typeof base.update>) => {
				const between = first;
				first = undefined;
				await between?.();
				return base.update(...args);
			},
		} as typeof base;
		const app = await withKey({ provider });
		const { Keys } = app.App.repositories;
		first = async () => {
			const other = await Keys.findById(app.id);
			other?.change.name("renamed");
			await Keys.update(other as never);
		};
		expect((await revoke(app, app.id)).json.item).toMatchObject({
			name: "renamed",
			revokedAt: "2027-01-01T09:00:00.000Z",
		});
	});

	test("owner works as elsewhere (#642)", async () => {
		class Mine extends entityOf(
			blueprintOf((ctx) => ({ userId: ctx.string })),
			{ name: "Mine", versioned: true, plugins: (ctx) => [ctx.apiKey] },
		) {}
		const Mines = repositoryOf({ entity: Mine, actions });
		const settings = {
			access: { scopes: [], context: { userId: "subject" } },
			owner: { key: "userId", context: "userId" },
		} as const;
		const Own = commandOf({
			name: "Own",
			useCases: {
				create: ctx.apiKeyCreate(Mines, {
					...settings,
					scopes: ["posts:read"],
				}),
				revoke: ctx.apiKeyRevoke(Mines, settings),
			},
		});
		const Api = outputOf({ name: "Api", commands: [Own] });
		const run = async (id: string, input: object, subject: string) =>
			Api.operations
				.find((operation) => operation.id === id)
				?.invoke(input, { principal: { subject, scopes: ["posts:read"] } })
				.catch(failed);
		const { item } = (await run(
			"Own.create",
			{ scopes: ["posts:read"] },
			"ana",
		)) as { item: { id: string; userId: string } };
		expect(item.userId).toBe("ana");
		expect(await run("Own.revoke", { id: item.id }, "bob")).toMatchObject({
			name: "UseCaseEntityNotFound",
		});
		expect(await run("Own.revoke", { id: item.id }, "ana")).toMatchObject({
			item: { id: item.id },
		});
	});
});

describe("auth.apiKey", () => {
	test("the caller is the key, never the bare id (#642)", async () => {
		const app = await withKey();
		const { json } = await app.call("/who", bearer(app.key));
		expect(json).toEqual({ subject: `apiKey:Key:${app.id}` });
	});

	test("unknown, revoked and expired are one 401 (#642)", async () => {
		const app = await withKey();
		const other = (await make(app, {})).json;
		await revoke(app, other.item.id);
		const start = `acme_live_${"a".repeat(43)}`;
		const unknown = await app.call("/who", bearer(`${start}_1`));
		const guessed = await app.call("/who", bearer(`${start}_${app.id}`));
		const revoked = await app.call("/who", bearer(other.key));
		app.clock.advance(91 * 86_400_000);
		const expired = await app.call("/who", bearer(app.key));
		expect(unknown.status).toBe(401);
		for (const { status, body } of [guessed, revoked, expired]) {
			expect({ status, body }).toEqual({ status: 401, body: unknown.body });
		}
	});

	test("a key holds its scopes alone (#642)", async () => {
		const app = await withKey();
		expect((await app.call("/keys/all", bearer(app.key))).status).toBe(403);
	});

	test("a token still says who calls, beside the keys (#642)", async () => {
		const app = await withKey();
		const { json } = await app.call("/who", await holder());
		expect(json).toEqual({ subject: "ana" });
	});

	test("a token cannot speak for a key (#642)", async () => {
		const app = await withKey();
		const forged = await signed(["posts:read"], {}, `apiKey:Key:${app.id}`);
		expect((await app.call("/who", bearer(forged))).status).toBe(401);
	});

	test("works alone, on a header of its own (#642)", async () => {
		const provider = inMemoryProvider();
		const { key } = await withKey({ provider });
		const alone = build({
			provider,
			auth: { apiKey: { repository: "Keys", header: "x-api-key" } },
		});
		const status = async (headers: Record<string, string>) =>
			(await alone.call("/who", headers)).status;
		expect(await status({ "x-api-key": key })).toBe(200);
		expect(await status(bearer(key))).toBe(401);
		expect(await status({ "x-api-key": "wrong" })).toBe(401);
		expect(await status({})).toBe(401);
	});

	test("auth.check applies to tokens only (#642)", async () => {
		const provider = inMemoryProvider();
		const { key } = await withKey({ provider });
		const checked = build({
			provider,
			auth: {
				jwt: { secret: named },
				check: { repository: "Keys", versionFrom: "version" },
				apiKey: { repository: "Keys" },
			},
		});
		expect((await checked.call("/who", bearer(key))).status).toBe(200);
		expect((await checked.call("/who", await holder())).status).toBe(401);
	});

	test("a limit per subject counts each key apart (#642)", async () => {
		const app = await withKey();
		const other = (await make(app, {})).json.key;
		const statuses: number[] = [];
		for (const key of [app.key, app.key, app.key, app.key, other]) {
			statuses.push((await app.call("/who", bearer(key))).status);
		}
		expect(statuses).toEqual([200, 200, 200, 429, 200]);
	});

	test("the key of a tenant holds nothing in another (#642)", async () => {
		const app = build({
			auth: {
				jwt: { secret: named, tenants: "teams" },
				apiKey: { repository: "AllTeamKeys", tenant: "teamId" },
			},
		});
		const token = async (teams: Record<string, string[]>, teamId = "a") =>
			bearer(await signed([], { teams, teamId }));
		const input = { name: "ci", scopes: ["posts:read"] };
		const own = await token({ a: ["keys:write", "posts:read"] });
		const made = await app.call("/team-keys", own, input);
		expect(made.status).toBe(200);
		const key = bearer(made.json.key);
		const read = (team: string) =>
			app.call("/named", { ...key, "x-team": team });
		expect((await read("a")).json).toEqual({ teamId: "a" });
		expect((await app.call("/own", key)).json).toEqual({ teamId: "a" });
		expect((await read("b")).status).toBe(403);
		// Nor where no tenant is asked: its scopes are of the tenant only.
		expect((await app.call("/who", key)).status).toBe(403);
		// The scope a key asks for is one its caller holds in that tenant.
		const elsewhere = await token({ a: ["keys:write"], b: ["posts:read"] });
		expect((await app.call("/team-keys", elsewhere, input)).status).toBe(403);
		// Another tenant finds no key to revoke.
		const { id } = made.json.item;
		const other = await token({ b: ["keys:write"] }, "b");
		const path = "/team-keys/revoke";
		expect((await app.call(path, other, { id })).status).toBe(404);
		expect((await app.call(path, own, { id })).status).toBe(200);
		expect((await read("a")).status).toBe(401);
	});

	test("is refused at build when it could not tell the tenant (#642)", () => {
		const refusal = (apiKey: { repository: string; tenant?: string }) =>
			why(() => build({ auth: { apiKey } }));
		expect(refusal({ repository: "TeamKeys", tenant: "teamId" })).toContain(
			"has a scope",
		);
		expect(refusal({ repository: "AllTeamKeys" })).toContain("teamId");
		expect(refusal({ repository: "Keys", tenant: "team" })).toContain(
			"has no key",
		);
		expect(refusal({ repository: "Nothing" })).toContain("names no repository");
	});

	test("the options say what is wrong (#642)", () => {
		const issue = (auth: object) =>
			httpOptionsIssue({ auth } as HttpOptions, "hono");
		const jwt = { secret: named };
		const apiKey = { repository: "Keys" };
		expect(issue({ apiKey })).toBeUndefined();
		expect(issue({ jwt, apiKey })).toBeUndefined();
		expect(issue({})).toContain("jwt, apiKey or both");
		expect(issue({ apiKey: {} })).toContain("hono.auth.apiKey");
		expect(issue({ apiKey: { ...apiKey, header: "a b" } })).toContain("header");
		expect(
			issue({ apiKey, check: { ...apiKey, versionFrom: "version" } }),
		).toContain("hono.auth.check");
	});

	test("the document says how to send a key (#642)", () => {
		const documentOf = (given?: Given) =>
			JSON.parse(build(given).table.docs?.handle().body ?? "null");
		expect(documentOf().components.securitySchemes).toEqual({
			bearer: {
				type: "http",
				scheme: "bearer",
				description: "An access token (a JSON Web Token) or an API key.",
			},
		});
		const apart = documentOf({
			auth: {
				jwt: { secret: named },
				apiKey: { repository: "Keys", header: "x-api-key" },
			},
		});
		expect(apart.components.securitySchemes.apiKey).toEqual({
			type: "apiKey",
			in: "header",
			name: "x-api-key",
		});
		expect(apart.paths["/who"].get.security).toEqual([
			{ bearer: ["posts:read"] },
			{ apiKey: ["posts:read"] },
		]);
	});
});

describe("apiKeysOf", () => {
	test("reads keys for a sink with no auth.apiKey, tokens beside them (#642)", async () => {
		const app = await withKey();
		const keys = apiKeysOf({ repository: app.App.repositories.Keys });
		const authenticator = keys.authenticator({
			otherwise: jwtOf({ secret }).authenticator(),
		});
		const read = async (headers: Record<string, string>) =>
			authenticator({
				header: (name: string) => headers[name],
				cookie: () => undefined,
			} as never);
		expect(await read(bearer(app.key))).toEqual(await keys.verify(app.key));
		expect(await read(await holder())).toMatchObject({ subject: "ana" });
		expect(await read({})).toBeNull();
		expect(await keys.verify("acme_live_x").catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
	});

	test("an id of any text or number finds its key (#642)", async () => {
		class Numbered extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Numbered",
				versioned: true,
				id: idOf(Integer),
				plugins: (ctx) => [ctx.apiKey],
			},
		) {}
		class Named extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Named",
				versioned: true,
				id: idOf(StringProperty),
				plugins: (ctx) => [ctx.apiKey],
			},
		) {}
		const settings = { access: { scopes: [] }, scopes: ["posts:read"] };
		const principal = { subject: "ana", scopes: ["posts:read"] };
		for (const [entity, id] of [
			[Numbered, 7],
			[Named, "não_é 1/2"],
		] as const) {
			const Keys = repositoryOf({ entity: entity as typeof Numbered, actions });
			const Own = commandOf({
				name: "Own",
				useCases: { create: ctx.apiKeyCreate(Keys, settings) },
			});
			const [create] = outputOf({ name: "Api", commands: [Own] }).operations;
			const made = await create?.invoke(
				{ id, scopes: ["posts:read"] },
				{ principal },
			);
			const { key } = made as { key: string };
			expect(key).toMatch(/^key_[\w-]{43}_[\w~-]+$/);
			const { subject } = await apiKeysOf({ repository: Keys }).verify(key);
			expect(subject).toBe(`apiKey:${entity.name}:${id}`);
		}
	});

	test("a sink knows the key by more than its subject, and who made it (#642)", async () => {
		const app = await withKey();
		const principal = await apiKeysOf({
			repository: app.App.repositories.Keys,
		}).verify(app.key);
		expect(apiKeyOriginOf(principal)).toMatchObject({ createdBy: "ana" });
		expect(apiKeyOriginOf({ ...principal })).toBeUndefined();
	});

	/** The entity of the keys of a tenant, as each program that shares a store declares it. */
	const teamKeyOf = () =>
		entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, teamId: ctx.string })),
			{
				name: "SharedKey",
				versioned: true,
				plugins: (ctx) => [ctx.apiKey],
			},
		);
	/** A key of the tenant `a`, made by a repository with a scope. */
	const makeIn = async (
		entity: ReturnType<typeof teamKeyOf>,
		provider: ReturnType<typeof inMemoryProvider>,
	) => {
		const Scoped = repositoryOf({
			entity,
			actions,
			provider,
			scope: { key: "teamId", context: "teamId" },
		});
		const Own = commandOf({
			name: "Own",
			useCases: {
				create: ctx.apiKeyCreate(Scoped, {
					access: { scopes: ["posts:read"], tenant: { context: "teamId" } },
					scopes: ["posts:read"],
				}),
			},
		});
		const [create] = outputOf({ name: "Api", commands: [Own] }).operations;
		const made = await create?.invoke(
			{ name: "ci", scopes: ["posts:read"] },
			{
				context: { teamId: "a" },
				principal: {
					subject: "ana",
					scopes: [],
					tenants: { a: ["posts:read"] },
				},
			},
		);
		return (made as { key: string }).key;
	};
	const inTenant = { scopes: [], tenants: { a: ["posts:read"] } };

	test("a program that does not know the keys have a tenant takes none (#642)", async () => {
		const provider = inMemoryProvider();
		const key = await makeIn(teamKeyOf(), provider);
		// Another program: its own class, and no repository with a scope.
		const All = repositoryOf({
			entity: teamKeyOf(),
			actions: ["findById"],
			provider,
		});
		const unaware = apiKeysOf({ repository: All });
		expect(await unaware.verify(key).catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
		const aware = apiKeysOf({ repository: All, tenant: "teamId" });
		expect(await aware.verify(key)).toMatchObject(inTenant);
	});

	test("nor does a reader made before the use case that makes them (#642)", async () => {
		const provider = inMemoryProvider();
		const entity = teamKeyOf();
		const All = repositoryOf({ entity, actions: ["findById"], provider });
		const early = apiKeysOf({ repository: All });
		const aware = apiKeysOf({ repository: All, tenant: "teamId" });
		const key = await makeIn(entity, provider);
		expect(await early.verify(key).catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
		expect(await aware.verify(key)).toMatchObject(inTenant);
	});

	test("with tenant, a key made with no scope counts in the tenant of its row (#642)", async () => {
		const provider = inMemoryProvider();
		const Keys = repositoryOf({ entity: teamKeyOf(), actions, provider });
		const Own = commandOf({
			name: "Own",
			useCases: {
				create: ctx.apiKeyCreate(Keys, {
					access: { scopes: [] },
					scopes: ["posts:read"],
				}),
			},
		});
		const [create] = outputOf({ name: "Api", commands: [Own] }).operations;
		const made = await create?.invoke(
			{ name: "ci", teamId: "a", scopes: ["posts:read"] },
			{ principal: { subject: "ana", scopes: ["posts:read"] } },
		);
		const { key } = made as { key: string };
		const aware = apiKeysOf({ repository: Keys, tenant: "teamId" });
		expect(await aware.verify(key)).toMatchObject(inTenant);
	});

	test("an id that none can be is a 401, and is not read (#642)", async () => {
		const base = inMemoryProvider();
		const read: unknown[] = [];
		const provider = {
			...base,
			findOne: (...args: Parameters<typeof base.findOne>) => {
				read.push(args);
				return base.findOne(...args);
			},
		} as typeof base;
		const start = `key_${"a".repeat(43)}`;
		const keysOf = (id?: typeof Integer | typeof StringProperty) =>
			apiKeysOf({
				repository: repositoryOf({
					entity: entityOf(
						blueprintOf(() => ({})),
						{
							name: "Odd",
							versioned: true,
							...(id && { id: idOf(id) }),
							plugins: (ctx) => [ctx.apiKey],
						},
					) as unknown as typeof Key,
					actions: ["findById"],
					provider,
				}),
			});
		for (const [keys, ids] of [
			[keysOf(), ["~00", "x", "7", "~FF"]],
			[
				keysOf(Integer),
				["x", "1~2E5", "1e3", "0x1", "~207", "9007199254740993"],
			],
			[keysOf(StringProperty), ["a~00", "~0A", "a".repeat(1025)]],
		] as const) {
			for (const id of ids) {
				const error = await keys.verify(`${start}_${id}`).catch(failed);
				expect([id, (error as Error).name]).toEqual([id, "Unauthenticated"]);
			}
		}
		expect(read).toEqual([]);
		await keysOf(Integer).verify(`${start}_7`).catch(failed);
		expect(read).toHaveLength(1);
	});

	/** An application with the use cases of the keys of `entity`, and a way to run them. */
	const withKeysOf = (
		entity: typeof Key,
		more: {
			readonly provider?: ReturnType<typeof inMemoryProvider>;
			readonly deletion?: "soft";
		} = {},
	) => {
		const Keys = repositoryOf({
			entity,
			actions: [...actions, "delete", "patch"],
			provider: inMemoryProvider(),
			...more,
		});
		const Own = commandOf({
			name: "Own",
			useCases: {
				create: ctx.apiKeyCreate(Keys, {
					access: { scopes: [] },
					scopes: ["posts:read"],
				}),
				revoke: ctx.apiKeyRevoke(Keys, { access: { scopes: [] } }),
			},
		});
		const { operations } = outputOf({ name: "Api", commands: [Own] });
		const run = (id: string, input: object) =>
			operations
				.find((operation) => operation.id === `Own.${id}`)
				?.invoke(input, {
					principal: { subject: "ana", scopes: ["posts:read"] },
				}) as Promise<{ key: string; item: { id: string } }>;
		return {
			Keys,
			run,
			make: (input: object = {}) =>
				run("create", { name: "ci", scopes: ["posts:read"], ...input }),
		};
	};

	test("SEC-84: a deleted key ends, whichever repository reads it", async () => {
		const provider = inMemoryProvider();
		const { Keys, make } = withKeysOf(Key, { provider, deletion: "soft" });
		// One that does not say its entities are deleted softly.
		const Reader = repositoryOf({
			entity: Key,
			actions: ["findById"],
			provider,
		});
		const { key, item } = await make();
		for (const repository of [Keys, Reader]) {
			expect(await apiKeysOf({ repository }).verify(key)).toBeDefined();
		}
		await Keys.delete(item.id);
		for (const repository of [Keys, Reader]) {
			const error = await apiKeysOf({ repository }).verify(key).catch(failed);
			expect(error).toBeInstanceOf(Unauthenticated);
		}
	});

	test("SEC-85: the keys of two entities with one id are two callers", async () => {
		const subjects: string[] = [];
		for (const name of ["StaffKey", "CustomerKey"]) {
			const { Keys, make } = withKeysOf(
				entityOf(
					blueprintOf((ctx) => ({ name: ctx.string })),
					{
						name,
						versioned: true,
						change: ["name"],
						id: idOf(Integer),
						plugins: (ctx) => [ctx.apiKey],
					},
				) as unknown as typeof Key,
			);
			const { key } = await make({ id: 7 });
			subjects.push(
				(await apiKeysOf({ repository: Keys }).verify(key)).subject,
			);
		}
		expect(subjects).toEqual(["apiKey:StaffKey:7", "apiKey:CustomerKey:7"]);
	});

	test("SEC-87: a key in use is revoked over the writes to its row", async () => {
		const base = inMemoryProvider();
		const wait = () => new Promise((resolve) => setTimeout(resolve, 1));
		const provider = {
			...base,
			findOne: async (...args: Parameters<typeof base.findOne>) => {
				await wait();
				return base.findOne(...args);
			},
			update: async (...args: Parameters<typeof base.update>) => {
				await wait();
				return base.update(...args);
			},
		} as typeof base;
		const { Keys, make, run } = withKeysOf(Key, { provider });
		const { item } = await make();
		let writes = 0;
		// More writes than a few tries, each between a read and its write.
		const busy = setInterval(() => {
			writes += 1;
			if (writes <= 40) Keys.patch(item.id, { name: `${writes}` });
		}, 0);
		const revoked = await run("revoke", { id: item.id }).catch(failed);
		clearInterval(busy);
		expect(revoked).toMatchObject({
			item: { revokedAt: expect.any(String) },
		});
	});

	test("SEC-88: refuses a tenant that an update of the key would change", () => {
		const Loose = repositoryOf({
			entity: entityOf(
				blueprintOf((ctx) => ({ teamId: ctx.string })),
				{
					name: "Loose",
					versioned: true,
					change: ["teamId"],
					plugins: (ctx) => [ctx.apiKey],
				},
			),
			actions: ["findById"],
		});
		expect(
			why(() => apiKeysOf({ repository: Loose, tenant: "teamId" })),
		).toContain("change list");
	});

	test("SEC-88: no class of a key lists what only its use cases write in change", () => {
		for (const key of ["digest", "scopes", "revokedAt", "expiresAt"] as const) {
			expect(
				why(() =>
					entityOf(
						blueprintOf((ctx) => ({ name: ctx.string })),
						{
							name: "Loose",
							change: [key as never],
							plugins: (ctx) => [ctx.apiKey],
						},
					),
				),
			).toContain("change list");
		}
	});

	test("SEC-88: a key whose row was moved to another tenant opens none", async () => {
		const provider = inMemoryProvider();
		const key = await makeIn(teamKeyOf(), provider);
		// Another program, whose class lets the tenant change.
		const Moving = repositoryOf({
			entity: entityOf(
				blueprintOf((ctx) => ({ name: ctx.string, teamId: ctx.string })),
				{
					name: "SharedKey",
					versioned: true,
					change: ["teamId"],
					plugins: (ctx) => [ctx.apiKey],
				},
			),
			actions: ["patch"],
			provider,
		});
		const All = repositoryOf({
			entity: teamKeyOf(),
			actions: ["findById"],
			provider,
		});
		const keys = apiKeysOf({ repository: All, tenant: "teamId" });
		expect(await keys.verify(key)).toMatchObject(inTenant);
		const id = key.slice(key.length - 36);
		await Moving.patch(id, { teamId: "b" });
		expect(await keys.verify(key).catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
		await Moving.patch(id, { teamId: "a" });
		expect(await keys.verify(key)).toMatchObject(inTenant);
	});

	test("the tenant of a key is the one its row holds, however the call wrote it (#642)", async () => {
		const upper = "0190A1B2-C3D4-7E5F-8A6B-7C8D9E0F1A2B";
		for (const [property, given, held] of [
			[Id, upper, upper.toLowerCase()],
			[Email, "Team@X.dev", undefined],
			[Integer, 7, 7],
		] as const) {
			const provider = inMemoryProvider();
			const entity = entityOf(
				blueprintOf(() => ({ teamId: property as typeof Id })),
				{ name: "Held", versioned: true, plugins: (ctx) => [ctx.apiKey] },
			);
			const Scoped = repositoryOf({
				entity,
				actions,
				provider,
				scope: { key: "teamId", context: "teamId" },
			});
			const All = repositoryOf({ entity, actions: ["findById"], provider });
			const Own = commandOf({
				name: "Own",
				useCases: {
					create: ctx.apiKeyCreate(Scoped, {
						access: { scopes: [] },
						scopes: ["posts:read"],
					}),
				},
			});
			const [create] = outputOf({ name: "Api", commands: [Own] }).operations;
			const answer = await create?.invoke(
				{ scopes: ["posts:read"] },
				{
					context: { teamId: given },
					principal: {
						subject: "ana",
						scopes: ["posts:read"],
						tenants: { [String(given)]: ["posts:read"] },
					},
				},
			);
			const made = answer as { key: string; item: { teamId: unknown } };
			if (held !== undefined) expect(made.item.teamId).toBe(held as never);
			const { tenants } = await apiKeysOf({
				repository: All,
				tenant: "teamId",
			}).verify(made.key);
			expect(Object.keys(tenants ?? {})).toEqual([String(made.item.teamId)]);
		}
	});

	test("SEC-84: a key that is restored opens again", async () => {
		const provider = inMemoryProvider();
		const { Keys, make } = withKeysOf(Key, { provider, deletion: "soft" });
		const Restoring = repositoryOf({
			entity: Key,
			actions: ["restore"],
			provider,
			deletion: "soft",
		});
		const { key, item } = await make();
		const keys = apiKeysOf({ repository: Keys });
		await Keys.delete(item.id);
		expect(await keys.verify(key).catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
		await Restoring.restore(item.id);
		expect(await keys.verify(key)).toBeDefined();
	});

	test("SEC-85: nor do two such keys own the entities of each other", async () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ text: ctx.string, ownerId: ctx.string })),
			{ name: "Note" },
		) {}
		const Notes = repositoryOf({
			entity: Note,
			actions: ["create", "findById"],
			provider: inMemoryProvider(),
		});
		const access = {
			scopes: ["posts:read"],
			context: { userId: "subject" },
		} as const;
		const owner = { key: "ownerId", context: "userId" } as const;
		const Own = commandOf({
			name: "Own",
			useCases: {
				add: ctx.create(Notes, { access, owner }),
				read: ctx.get(Notes, { access, owner }),
			},
		});
		const [add, read] = outputOf({ name: "Api", commands: [Own] }).operations;
		const callers = [];
		for (const name of ["StaffKey", "CustomerKey"]) {
			const { Keys, make } = withKeysOf(
				entityOf(
					blueprintOf((ctx) => ({ name: ctx.string })),
					{
						name,
						versioned: true,
						change: ["name"],
						id: idOf(Integer),
						plugins: (ctx) => [ctx.apiKey],
					},
				) as unknown as typeof Key,
			);
			const { key } = await make({ id: 7 });
			callers.push(await apiKeysOf({ repository: Keys }).verify(key));
		}
		const [staff, customer] = callers;
		const added = await add?.invoke(
			{ text: "staff only" },
			{ principal: staff },
		);
		const { id } = (added as { item: { id: string } }).item;
		const readAs = async (principal: typeof staff) =>
			read?.invoke({ id }, { principal });
		expect(await readAs(staff)).toBeDefined();
		expect(await readAs(customer).catch(failed)).toBeInstanceOf(Error);
	});

	test("a key opens after its entity and its tenant key are renamed (#642)", async () => {
		const provider = inMemoryProvider();
		const appOf = (entity: typeof TeamKey, tenant: string) => {
			const Scoped = repositoryOf({
				entity,
				actions,
				scope: { key: tenant as "teamId", context: "teamId" },
			});
			const All = repositoryOf({ entity, actions: ["findById"] });
			const Own = commandOf({
				name: "Own",
				useCases: {
					create: ctx.apiKeyCreate(Scoped, {
						access: { scopes: ["posts:read"], tenant: { context: "teamId" } },
						scopes: ["posts:read"],
					}),
				},
			});
			return applicationOf({
				name: "renamed",
				provider,
				entities: { [entity.name]: entity },
				repositories: { Scoped, All },
				commands: { Own },
				outputs: { Api: outputOf({ name: "Api", commands: [Own] }) },
			});
		};
		const Old = appOf(TeamKey, "teamId");
		const made = await Old.outputs.Api.operations[0]?.invoke(
			{ name: "ci", scopes: ["posts:read"] },
			{
				context: { teamId: "a" },
				principal: {
					subject: "ana",
					scopes: [],
					tenants: { a: ["posts:read"] },
				},
			},
		);
		const { key } = made as { key: string };
		const New = appOf(
			class SpaceKey extends entityOf(
				blueprintOf((ctx) => ({
					name: ctx.string,
					spaceId: StringProperty.with({ renamedFrom: "teamId" }),
				})),
				{
					name: "SpaceKey",
					previousNames: ["TeamKey"],
					versioned: true,
					plugins: (ctx) => [ctx.apiKey],
				},
			) {} as unknown as typeof TeamKey,
			"spaceId",
		);
		await New.migrate({ mode: "apply", destructive: true });
		const repository = New.repositories.All;
		expect(
			await apiKeysOf({ repository, tenant: "spaceId" }).verify(key),
		).toMatchObject({ tenants: { a: ["posts:read"] } });
	});

	test("the keys of an entity are not those of another (#642)", async () => {
		const app = await withKey();
		const others = apiKeysOf({
			repository: app.App.repositories.AllTeamKeys,
			tenant: "teamId",
		});
		expect(await others.verify(app.key).catch(failed)).toBeInstanceOf(
			Unauthenticated,
		);
	});
});
