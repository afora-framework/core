import { afterEach, describe, expect, test } from "bun:test";
import {
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	jwtOf,
	sinkOf,
} from "../../adapters";
import { outboxEvents } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	resetRuntime,
	StdUseCases,
} from "../../index";
import { manualClock } from "../../testing/index";
import { Delivery, deliveriesOf } from "../delivery";
import { sessionsWhere } from "./session-store";

// #669: a caller sees where they are signed in and ends what they choose. The
// use cases read ids from outside, so what they refuse is most of the file.

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_SESSION_LIST_TEST_SECRET" } as const;
process.env[named.env] = secret;
const ctx = StdUseCases.context;

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, sessionVersion: ctx.integer })),
	{
		name: "Member",
		versioned: true,
		change: ["sessionVersion", "name"],
		sensitive: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
class Device extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Device",
		plugins: (ctx) => [ctx.session, ctx.sessionDevice],
		expires: { after: { days: 30 } },
	},
) {}
class Key extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Key", versioned: true, plugins: (ctx) => [ctx.apiKey] },
) {}

const PASSWORD = "S3nha!forte";
const deviceActions = [
	"create",
	"findById",
	"increment",
	"delete",
	"findPage",
	"findMany",
] as const;
const token = {
	secret: named,
	expiresIn: 600,
	scopes: ["read"],
	refresh: { expiresIn: 86_400 },
} as const;
const caller = { context: { userId: "subject" } } as const;
const owner = { key: "subject", context: "userId" } as const;

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

interface Reply {
	readonly status: number;
	// biome-ignore lint/suspicious/noExplicitAny: the JSON of any answer
	readonly json: any;
}

function build(given: { readonly version?: boolean } = {}) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	const provider = inMemoryProvider();
	const Members = repositoryOf({
		entity: Member,
		provider,
		actions: ["findById", "findByEmail", "create", "update", "increment"],
	});
	const Devices = repositoryOf({
		entity: Device,
		provider,
		actions: deviceActions,
	});
	const Keys = repositoryOf({
		entity: Key,
		provider,
		actions: ["create", "findById"],
	});
	const tokens = given.version
		? ({ ...token, versionFrom: "sessionVersion" } as const)
		: token;
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, { values: { sessionVersion: 0 } }),
			login: ctx.login(Members, {
				token: tokens,
				sessions: Devices,
				device: { label: "context.agent", address: "context.ip" },
				route: { method: "post", path: "/login" },
			}),
			refresh: ctx.refresh(Members, {
				token: tokens,
				sessions: Devices,
				route: { method: "post", path: "/refresh" },
			}),
			changePassword: ctx.changePassword(Members, {
				owner: { key: "id", context: "userId" },
				sessions: Devices,
				access: caller,
				route: { method: "post", path: "/password" },
			}),
			key: ctx.apiKeyCreate(Keys, {
				access: {},
				scopes: ["read"],
				route: { method: "post", path: "/keys" },
			}),
			sessions: ctx.sessionList(Devices, {
				owner,
				access: caller,
				route: { method: "get", path: "/sessions" },
			}),
			revoke: ctx.sessionRevoke(Devices, {
				owner,
				access: caller,
				route: { method: "delete", path: "/sessions/{id}" },
			}),
			revokeAll: ctx.sessionRevokeAll(Devices, {
				owner,
				access: caller,
				route: { method: "post", path: "/sessions/end" },
			}),
		}),
	});
	const http: HttpOptions = {
		context: { headers: { agent: "user-agent", ip: "x-ip" } },
		auth: { jwt: { secret: named }, apiKey: { repository: "Keys" } },
	};
	const App = applicationOf({
		name: "sessions",
		entities: { Member, Device, Key },
		repositories: { Members, Devices, Keys },
		commands: { Auth },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Auth],
				pipe: [capture({ auth: http.auth })],
			}),
		},
		runtime: { clock },
	});
	const served = App.outputs.Api.build() as unknown as {
		readonly operations: Served[0];
		readonly context: Served[2];
	};
	const { routes } = compileRoutes(served.operations, http, served.context, {
		source: "test",
	});
	const call = async (
		name: string,
		body: Record<string, unknown> = {},
		{
			bearer,
			...headers
		}: { readonly bearer?: string; readonly [header: string]: unknown } = {},
	): Promise<Reply> => {
		const route = routes.find((item) => item.operation.name === name);
		const request: HttpRequest = {
			param: (key) => body[key] as string | undefined,
			query: () => body as never,
			header: (key) =>
				key === "content-type"
					? "application/json"
					: key === "authorization"
						? bearer && `Bearer ${bearer}`
						: (headers[key] as string | undefined),
			text: () => JSON.stringify(body),
		};
		const result = await (route as NonNullable<typeof route>).handle(request);
		return {
			status: result.status,
			json: JSON.parse((result.body as string | undefined) || "null"),
		};
	};
	const join = async (email: string) => {
		const made = await call("register", {
			name: "A",
			email,
			password: PASSWORD,
		});
		const enter = async (agent?: string, ip?: string) => {
			const { json } = await call(
				"login",
				{ email, password: PASSWORD },
				{ "user-agent": agent, "x-ip": ip },
			);
			return json as { token: string; refreshToken: string };
		};
		return { id: made.json.item.id as string, enter };
	};
	const list = async (bearer: string) =>
		(await call("sessions", {}, { bearer })).json.items as {
			id: string;
			createdAt: string;
			lastUsedAt: string;
			expiresAt?: string;
			current: boolean;
			label?: string;
			address?: string;
		}[];
	const refreshes = async (refreshToken: string) =>
		(await call("refresh", { refreshToken })).status === 200;
	return { App, Members, Devices, clock, call, join, list, refreshes };
}

const jsonOf = (jwt: string): Record<string, unknown> =>
	JSON.parse(Buffer.from(jwt.split(".")[1] as string, "base64url").toString());

afterEach(() => resetRuntime());

describe("sessionList (#669)", () => {
	test("gives the sessions of the caller, the last made first, and marks the one that calls (#669)", async () => {
		const { join, list, clock } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter("Phone", "10.0.0.1");
		clock.advance({ minutes: 1 });
		const desk = await ana.enter();
		const seen = await list(phone.token);
		expect(
			seen.map(({ id: _id, expiresAt: _expiresAt, ...rest }) => rest),
		).toEqual([
			{
				createdAt: "2027-01-01T09:01:00.000Z",
				lastUsedAt: "2027-01-01T09:01:00.000Z",
				current: false,
			},
			{
				createdAt: "2027-01-01T09:00:00.000Z",
				lastUsedAt: "2027-01-01T09:00:00.000Z",
				current: true,
				label: "Phone",
				address: "10.0.0.1",
			},
		]);
		expect(seen[1]?.expiresAt).toBe("2027-01-31T09:00:00.000Z");
		expect((await list(desk.token)).map(({ current }) => current)).toEqual([
			true,
			false,
		]);
	});

	test("a refresh moves lastUsedAt, and the access token it gives still names the session (#669)", async () => {
		const { join, list, call, clock } = build();
		const ana = await join("ana@x.dev");
		const { refreshToken } = await ana.enter("Phone");
		clock.advance({ hours: 1 });
		const { json } = await call("refresh", { refreshToken });
		const [seen] = await list(json.token);
		expect(seen).toMatchObject({
			createdAt: "2027-01-01T09:00:00.000Z",
			lastUsedAt: "2027-01-01T10:00:00.000Z",
			label: "Phone",
			current: true,
		});
	});

	test("never gives a session of another account (#669)", async () => {
		const { join, list } = build();
		const ana = await (await join("ana@x.dev")).enter();
		const rui = await (await join("rui@x.dev")).enter();
		const [hers] = await list(ana.token);
		const his = await list(rui.token);
		expect(his).toHaveLength(1);
		expect(his[0]?.id).not.toBe(hers?.id as string);
	});

	test("gives no token, no generation and no subject (#669)", async () => {
		const { join, call } = build();
		const ana = await join("ana@x.dev");
		const signed = await ana.enter("Phone", "10.0.0.1");
		const { json } = await call("sessions", {}, { bearer: signed.token });
		expect(Object.keys(json.items[0]).sort()).toEqual([
			"address",
			"createdAt",
			"current",
			"expiresAt",
			"id",
			"label",
			"lastUsedAt",
		]);
		const text = JSON.stringify(json);
		for (const hidden of [
			signed.token,
			signed.refreshToken,
			String(jsonOf(signed.refreshToken).jti),
			ana.id,
			"generation",
		]) {
			expect(text).not.toContain(hidden);
		}
	});

	test("pages, 100 at most (#669)", async () => {
		const { join, call } = build();
		const ana = await join("ana@x.dev");
		await ana.enter();
		const { token: bearer } = await ana.enter();
		const { json } = await call("sessions", { limit: "1" }, { bearer });
		expect(json.items).toHaveLength(1);
		expect(json).toMatchObject({ total: 2, limit: 1, offset: 0 });
		expect((await call("sessions", { limit: "101" }, { bearer })).status).toBe(
			400,
		);
	});

	test("a session past its time is not listed, and cannot be ended or refreshed (#669)", async () => {
		const { join, list, clock, refreshes, call } = build();
		const ana = await join("ana@x.dev");
		const old = await ana.enter();
		const [{ id } = { id: "" }] = await list(old.token);
		clock.advance({ days: 30 });
		const now = await ana.enter();
		expect(await list(now.token)).toHaveLength(1);
		expect((await call("revoke", { id }, { bearer: now.token })).status).toBe(
			404,
		);
		expect(await refreshes(old.refreshToken)).toBe(false);
	});

	test("finds the sessions of an account whose id is a number (#669)", async () => {
		const Devices = repositoryOf({
			entity: Device,
			provider: inMemoryProvider(),
			actions: deviceActions,
		});
		await Devices.create(new Device({ subject: 7, generation: 0 }));
		await Devices.create(new Device({ subject: 70, generation: 0 }));
		const List = ctx.sessionList(Devices, { owner });
		const { total } = await commandOf({
			name: "Own",
			useCases: { list: List },
		}).run("list", {}, { context: { userId: "7" } });
		expect(total).toBe(1);
	});
});

describe("what a session keeps of the device (#669)", () => {
	test("is short text with no control character, whatever the header says (#669)", async () => {
		const { join, list } = build();
		const ana = await join("ana@x.dev");
		const { token: bearer } = await ana.enter(
			`\u0000<b>\u202Ex\u001b[31m${"😀".repeat(500)}`,
			"1".repeat(500),
		);
		const [seen] = await list(bearer);
		expect(seen?.label?.startsWith("<b>x[31m😀")).toBe(true);
		expect([...(seen?.label ?? "")]).toHaveLength(200);
		expect(seen?.address).toHaveLength(64);
	});

	test("is left out when the request says nothing, or only blanks (#669)", async () => {
		const { join, list } = build();
		const ana = await join("ana@x.dev");
		const [seen] = await list((await ana.enter("  ")).token);
		expect(seen).not.toHaveProperty("label");
		expect(seen).not.toHaveProperty("address");
	});

	test("needs the plugin sessionDevice, sessions, and a context key (#669)", () => {
		class Plain extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Plain", plugins: (ctx) => [ctx.session] },
		) {}
		const Members = repositoryOf({ entity: Member, actions: ["findByEmail"] });
		const actions = ["create", "findById", "increment", "delete"] as const;
		const Plains = repositoryOf({ entity: Plain, actions });
		const Devices = repositoryOf({ entity: Device, actions });
		const label = "context.agent" as const;
		const login = (options: object) => () =>
			ctx.login(Members, { token, ...options } as never);
		expect(login({ sessions: Plains, device: { label } })).toThrow(
			/sessionDevice/,
		);
		expect(login({ device: { label } })).toThrow(/sessions/);
		for (const device of [{}, { label: "agent" }, { name: label }, label]) {
			expect(login({ sessions: Devices, device })).toThrow(/device/);
		}
		expect(login({ sessions: Devices, device: { label } })).not.toThrow();
	});
});

describe("sessionRevoke (#669)", () => {
	test("ends one session: it cannot refresh, and the others still can (#669)", async () => {
		const { join, list, call, refreshes } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter("Phone");
		const desk = await ana.enter("Desk");
		const lost = (await list(desk.token)).find((s) => s.label === "Phone");
		expect(
			await call("revoke", { id: lost?.id }, { bearer: desk.token }),
		).toEqual({ status: 200, json: { done: true } });
		expect(await refreshes(phone.refreshToken)).toBe(false);
		expect(await refreshes(desk.refreshToken)).toBe(true);
	});

	test("answers a session of another account as one that does not exist, and leaves it (#669)", async () => {
		const { join, list, call, refreshes } = build();
		const ana = await (await join("ana@x.dev")).enter();
		const rui = await (await join("rui@x.dev")).enter();
		const [hers] = await list(ana.token);
		const other = await call("revoke", { id: hers?.id }, { bearer: rui.token });
		const none = await call(
			"revoke",
			{ id: "01a173d2-051c-77bb-8166-a371e999573e" },
			{ bearer: rui.token },
		);
		expect(other.status).toBe(404);
		expect(other.json).toEqual(none.json);
		expect(await refreshes(ana.refreshToken)).toBe(true);
	});

	test("a refresh in progress when its session ends gives nothing (#669)", async () => {
		const provider = inMemoryProvider();
		const Members = repositoryOf({
			entity: Member,
			provider,
			actions: ["findById", "findByEmail", "create"],
		});
		let before: (() => Promise<unknown>) | undefined;
		const Devices = repositoryOf({
			entity: Device,
			provider: {
				...provider,
				increment: async (...args: never[]) => {
					await before?.();
					return (provider.increment as (...given: never[]) => never)(...args);
				},
			} as typeof provider,
			actions: deviceActions,
		});
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Members, { values: { sessionVersion: 0 } }),
				login: ctx.login(Members, { token, sessions: Devices }),
				refresh: ctx.refresh(Members, { token, sessions: Devices }),
				revokeAll: ctx.sessionRevokeAll(Devices, { owner }),
			}),
		});
		// biome-ignore lint/suspicious/noExplicitAny: its answers, by name
		const run = Auth.run as (...args: unknown[]) => Promise<any>;
		const { item } = await run(
			"register",
			{ name: "A", email: "ana@x.dev", password: PASSWORD },
			{ context: { userId: "x" } },
		);
		const { refreshToken } = await run(
			"login",
			{ email: "ana@x.dev", password: PASSWORD },
			{ context: { userId: "x" } },
		);
		before = () => run("revokeAll", {}, { context: { userId: item.id } });
		await expect(
			run("refresh", { refreshToken }, { context: { userId: "x" } }),
		).rejects.toMatchObject({ name: "UseCaseInvalidCredentials" });
		expect(await Devices.findMany()).toHaveLength(0);
	});
});

describe("sessionRevokeAll (#669)", () => {
	test("ends every session of the caller, and of nobody else (#669)", async () => {
		const { join, call, refreshes } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter();
		const desk = await ana.enter();
		const rui = await (await join("rui@x.dev")).enter();
		expect(await call("revokeAll", {}, { bearer: desk.token })).toEqual({
			status: 200,
			json: { revoked: 2 },
		});
		expect(await refreshes(phone.refreshToken)).toBe(false);
		expect(await refreshes(desk.refreshToken)).toBe(false);
		expect(await refreshes(rui.refreshToken)).toBe(true);
	});

	test("keepCurrent keeps the session that calls (#669)", async () => {
		const { join, call, refreshes } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter();
		const desk = await ana.enter();
		const { json } = await call(
			"revokeAll",
			{ keepCurrent: true },
			{ bearer: desk.token },
		);
		expect(json).toEqual({ revoked: 1 });
		expect(await refreshes(phone.refreshToken)).toBe(false);
		expect(await refreshes(desk.refreshToken)).toBe(true);
	});

	test("keepCurrent is refused, and ends nothing, when the caller has no session (#669)", async () => {
		const { join, call, refreshes, App } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter();
		// Signed by the same secret, for no session.
		const bearer = await jwtOf({ secret }).sign(
			{ subject: ana.id },
			{ expiresIn: 2 ** 31 },
		);
		const refused = await call("revokeAll", { keepCurrent: true }, { bearer });
		expect(refused.status).toBe(403);
		await expect(
			App.commands.Auth.run(
				"revokeAll",
				{ keepCurrent: true },
				{ context: { userId: ana.id } },
			),
		).rejects.toMatchObject({ name: "Forbidden" });
		expect(await refreshes(phone.refreshToken)).toBe(true);
		// Without it, there is nothing to keep.
		expect((await call("revokeAll", {}, { bearer })).json).toEqual({
			revoked: 1,
		});
	});
});

describe("who may call them (#669)", () => {
	test("an access token whose session ended reaches none of the three (#669)", async () => {
		const { join, list, call, refreshes } = build();
		const ana = await join("ana@x.dev");
		const stolen = await ana.enter("Stolen");
		const desk = await ana.enter("Desk");
		const seen = await list(desk.token);
		const mine = seen.find(({ label }) => label === "Desk");
		const other = seen.find(({ label }) => label === "Stolen");
		await call("revoke", { id: other?.id }, { bearer: stolen.token });
		const as = { bearer: stolen.token };
		expect((await call("sessions", {}, as)).status).toBe(401);
		expect((await call("revoke", { id: mine?.id }, as)).status).toBe(401);
		expect((await call("revokeAll", {}, as)).status).toBe(401);
		expect(await refreshes(desk.refreshToken)).toBe(true);
	});

	test("a token that names the session of another account is refused (#669)", async () => {
		const { join, call } = build();
		const ana = await (await join("ana@x.dev")).enter();
		const rui = await join("rui@x.dev");
		const bearer = await jwtOf({ secret }).sign(
			{ subject: rui.id, claims: { sid: jsonOf(ana.token).sid as string } },
			{ expiresIn: 2 ** 31 },
		);
		expect((await call("sessions", {}, { bearer })).status).toBe(401);
	});

	test("an API key has no sessions, and ends none (#669)", async () => {
		const { join, call, refreshes, list } = build();
		const ana = await (await join("ana@x.dev")).enter();
		const bearer = (
			await call("key", { scopes: ["read"] }, { bearer: ana.token })
		).json.key as string;
		expect(bearer).toBeString();
		const [mine] = await list(ana.token);
		for (const [name, body] of [
			["sessions", {}],
			["revoke", { id: mine?.id }],
			["revokeAll", {}],
		] as const) {
			expect((await call(name, body, { bearer })).status).toBe(403);
		}
		expect(await refreshes(ana.refreshToken)).toBe(true);
	});

	test("a session of another tenant is neither listed nor ended (#669)", async () => {
		class Held extends entityOf(
			blueprintOf((ctx) => ({ tenantId: ctx.string })),
			{
				name: "Held",
				plugins: (ctx) => [ctx.session],
				expires: { after: { days: 1 } },
			},
		) {}
		const provider = inMemoryProvider();
		const Rows = repositoryOf({
			entity: Held,
			provider,
			actions: deviceActions,
			scope: { key: "tenantId", context: "tenantId" },
		});
		const context = (tenantId: string) => ({
			context: { userId: "7", tenantId },
		});
		const All = commandOf({
			name: "All",
			useCases: (ctx) => ({
				list: ctx.sessionList(Rows, { owner }),
				revoke: ctx.sessionRevoke(Rows, { owner }),
				revokeAll: ctx.sessionRevokeAll(Rows, { owner }),
			}),
		});
		const made = await repositoryOf({
			entity: Held,
			provider,
			actions: ["create"],
		}).create(new Held({ subject: "7", generation: 0, tenantId: "a" }));
		expect((await All.run("list", {}, context("b"))).total).toBe(0);
		await expect(
			All.run("revoke", { id: made.id }, context("b")),
		).rejects.toMatchObject({ name: "UseCaseEntityNotFound" });
		expect(await All.run("revokeAll", {}, context("b"))).toEqual({
			revoked: 0,
		});
		expect((await All.run("list", {}, context("a"))).total).toBe(1);
	});
});

describe("what a session must be (#669)", () => {
	const Devices = repositoryOf({ entity: Device, actions: deviceActions });

	test("needs owner, by the subject of the session alone (#669)", () => {
		for (const make of [
			ctx.sessionList,
			ctx.sessionRevoke,
			ctx.sessionRevokeAll,
		] as unknown as ((...args: unknown[]) => unknown)[]) {
			expect(() => make(Devices, {})).toThrow(/owner/);
			expect(() =>
				make(Devices, { owner: { key: "id", context: "userId" } }),
			).toThrow(/subject/);
			expect(() => make(Devices, { owner })).not.toThrow();
		}
	});

	test("sessionList needs an entity that expires (#669)", () => {
		class Forever extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Forever", plugins: (ctx) => [ctx.session] },
		) {}
		const Rows = repositoryOf({ entity: Forever, actions: deviceActions });
		expect(() => ctx.sessionList(Rows, { owner })).toThrow(/expires/);
	});

	test("no entity opens the subject of a session, nor its device, to change (#669)", () => {
		for (const key of ["subject", "label", "address"]) {
			expect(() =>
				entityOf(
					blueprintOf(() => ({})),
					{
						plugins: (ctx) => [ctx.session, ctx.sessionDevice],
						change: [key as never],
					},
				),
			).toThrow();
		}
	});

	test("the claim sid is of the session: token.claims cannot name it (#669)", () => {
		const Members = repositoryOf({ entity: Member, actions: ["findByEmail"] });
		expect(() =>
			ctx.login(Members, {
				token: { ...token, claims: { sid: "name" } },
				sessions: Devices,
			}),
		).toThrow(/"sid"/);
	});
});

describe("a new password and the sessions (#669)", () => {
	test("changePassword with sessions ends them all, with no token version (#669)", async () => {
		const { join, call, refreshes, Devices } = build();
		const ana = await join("ana@x.dev");
		const phone = await ana.enter();
		const desk = await ana.enter();
		const rui = await (await join("rui@x.dev")).enter();
		const { status } = await call(
			"changePassword",
			{ id: ana.id, currentPassword: PASSWORD, password: "S3nha!nova" },
			{ bearer: desk.token },
		);
		expect(status).toBe(200);
		expect(await refreshes(phone.refreshToken)).toBe(false);
		expect(await refreshes(desk.refreshToken)).toBe(false);
		expect(await refreshes(rui.refreshToken)).toBe(true);
		expect(await Devices.findMany()).toHaveLength(1);
	});

	test("a wrong current password ends none (#669)", async () => {
		const { join, call, refreshes } = build();
		const ana = await join("ana@x.dev");
		const desk = await ana.enter();
		await call(
			"changePassword",
			{ id: ana.id, currentPassword: "S3nha!errada", password: "S3nha!nova" },
			{ bearer: desk.token },
		);
		expect(await refreshes(desk.refreshToken)).toBe(true);
	});
});

const policy = { publisher: "broker", topic: "auth" } as never;

describe("a command with a transaction (#669)", () => {
	const reused = async (extend: boolean, more: object = {}) => {
		const provider = inMemoryProvider();
		const Members = repositoryOf({
			entity: Member,
			provider,
			actions: ["findById", "findByEmail", "create"],
		});
		const Devices = repositoryOf({
			entity: Device,
			provider,
			actions: deviceActions,
		});
		const Refresh = ctx.refresh(Members, { token, sessions: Devices });
		const Declared = commandOf({
			name: "Auth",
			transaction: true,
			...more,
			useCases: (ctx) => ({
				register: ctx.register(Members, { values: { sessionVersion: 0 } }),
				login: ctx.login(Members, { token, sessions: Devices }),
				refresh: extend ? class Mine extends Refresh {} : Refresh,
			}),
		});
		const Deliveries = deliveriesOf({ provider });
		const App = applicationOf({
			name: "App",
			provider,
			entities: { Member, Device, Delivery },
			repositories: { Members, Devices, Deliveries },
			publishers: { broker: { publish: async () => {} } },
			delivery: { repository: Deliveries },
			commands: { Auth: Declared },
		} as never) as unknown as {
			commands: { Auth: typeof Declared };
			repositories: { Devices: typeof Devices };
		};
		const { Auth } = App.commands;
		const ana = { email: "ana@x.dev", password: PASSWORD };
		await Auth.run("register", { name: "A", ...ana });
		const { refreshToken } = await Auth.run("login", ana);
		await Auth.run("refresh", { refreshToken });
		await expect(Auth.run("refresh", { refreshToken })).rejects.toMatchObject({
			name: "UseCaseInvalidCredentials",
		});
		return (await App.repositories.Devices.findMany()).length;
	};

	test("the session of a refresh token used again ends, though the refresh is refused (#669)", async () => {
		expect(await reused(false)).toBe(0);
	});

	test("with a policy that stores the events too (#669)", async () => {
		expect(await reused(false, { events: outboxEvents(policy) })).toBe(0);
	});

	test("a class that extends refresh runs in the transaction, all of it (#669)", async () => {
		expect(await reused(true)).toBe(1);
	});

	test("the checks of the first call are those of any use case (#669)", async () => {
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById"],
		});
		const Devices = repositoryOf({
			entity: Device,
			provider: inMemoryProvider(),
			actions: deviceActions,
		});
		const make = () =>
			commandOf({
				name: "Auth",
				transaction: true,
				events: outboxEvents(policy),
				useCases: (ctx) => ({
					refresh: ctx.refresh(Members, { token, sessions: Devices }),
				}),
			});
		expect(make).toThrow(/share one provider/);
	});

	test("outboxEvents without an application is told by refresh as by any (#669)", async () => {
		const provider = inMemoryProvider();
		const Auth = commandOf({
			name: "Auth",
			transaction: true,
			events: outboxEvents(policy),
			useCases: (ctx) => ({
				refresh: ctx.refresh(
					repositoryOf({ entity: Member, provider, actions: ["findById"] }),
					{
						token,
						sessions: repositoryOf({
							entity: Device,
							provider,
							actions: deviceActions,
						}),
					},
				),
			}),
		});
		await expect(
			Auth.run("refresh", { refreshToken: "x" }),
		).rejects.toMatchObject({ name: "InvalidCommandDeclaration" });
	});
});

describe("what a query and a device send (#669)", () => {
	test("one id is asked for as it is, so that an index of it serves (#669)", () => {
		expect<unknown>(
			sessionsWhere("01a173d2-051c-77bb-8166-a371e999573e"),
		).toEqual({
			subject: "01a173d2-051c-77bb-8166-a371e999573e",
		});
		expect<unknown>(sessionsWhere("12")).toEqual({
			subject: { in: ["12", 12] },
		});
	});

	test("the separators of lines leave a label too (#669)", async () => {
		const { join, Devices } = build();
		await (await join("ana@x.dev")).enter("a\u2028b\u2029c");
		expect((await Devices.findMany())[0]?.label).toBe("abc");
	});

	test("which claims an application may name (#669)", () => {
		const Members = repositoryOf({
			entity: Member,
			actions: ["findById", "findByEmail"],
		});
		const Devices = repositoryOf({ entity: Device, actions: deviceActions });
		const claiming =
			(claim: string, more: object = {}, sessions = false) =>
			() =>
				ctx.login(Members, {
					token: { ...token, ...more, claims: { [claim]: "id" } },
					...(sessions ? { sessions: Devices } : {}),
				});
		for (const claim of ["sid", "gen", "jti", "ver"]) {
			expect(claiming(claim)).not.toThrow();
		}
		for (const claim of ["gen", "jti"]) {
			expect(claiming(claim, {}, true)).not.toThrow();
		}
		expect(claiming("sid", {}, true)).toThrow(/"sid"/);
		expect(claiming("ver", { versionFrom: "sessionVersion" })).toThrow(/"ver"/);
	});
});
