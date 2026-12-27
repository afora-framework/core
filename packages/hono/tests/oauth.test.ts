import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { Hono } from "hono";
import { oidcFake } from "../../../tests/support/oidc-fake";
import { hono } from "../src/index";

// #340: sign in with an identity provider over HTTP. The provider runs on
// this machine; the browser is a cookie jar of one cookie.

process.env.AFORA_HONO_OAUTH_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: { env: "AFORA_HONO_OAUTH_SECRET" },
	scopes: ["self"],
} as const;

const fake = await oidcFake();
process.env.AFORA_HONO_OAUTH_CLIENT = fake.clientSecret;
afterAll(() => {
	fake.stop();
});
const provider = {
	issuer: fake.url,
	clientId: fake.clientId,
	clientSecret: { env: "AFORA_HONO_OAUTH_CLIENT" },
	redirectUri: "https://app.example/back",
	allowLoopback: true,
} as const;

class Reader extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.optional.email, plan: ctx.string })),
	{ name: "Reader", unique: ["email"] },
) {}
class Account extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Account", plugins: (ctx) => [ctx.identity] },
) {}

class Me extends useCaseOf({
	name: "Me",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	route: { method: "get", path: "/me" },
	access: { scopes: ["self"], context: { userId: "subject" } },
}) {
	override async execute() {
		return { id: this.context.userId };
	}
}

function build() {
	const Readers = repositoryOf({
		entity: Reader,
		actions: ["findById", "create", "delete", "count"],
	});
	const Accounts = repositoryOf({
		entity: Account,
		actions: ["findByIdentity", "create"],
	});
	const Access = commandOf({
		name: "Access",
		useCases: (ctx) => ({
			start: ctx.oauthStart(Readers, {
				provider,
				token,
				route: { method: "post", path: "/start" },
				access: { public: true },
			}),
			back: ctx.oauthCallback(Readers, {
				provider,
				identities: Accounts,
				token,
				create: { values: { plan: "free" } },
				route: { method: "post", path: "/back" },
				access: { public: true },
			}),
			me: Me,
		}),
	});
	const Api = outputOf({
		name: "Api",
		commands: [Access],
		pipe: [hono({ auth: { jwt: { secret: token.secret } } })],
	});
	const app = applicationOf({
		name: "readers",
		provider: inMemoryProvider(),
		entities: { Reader, Account },
		repositories: { Readers, Accounts },
		commands: { Access },
		outputs: { Api },
	});
	const http = app.outputs.Api.build() as Hono;
	const post = (path: string, body: object, cookie?: string) =>
		http.request(path, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(cookie === undefined ? {} : { cookie }),
			},
			body: JSON.stringify(body),
		});
	/** The browser asks, signs in as `user`, and comes back with a code. */
	const visit = async (user: object) => {
		const response = await post("/start", {});
		const set = response.headers.get("set-cookie") ?? "";
		const { url, ...rest } = (await response.json()) as { url: string };
		return {
			set,
			rest,
			cookie: set.split(";")[0] as string,
			answer: fake.signIn(url, { ...user }),
		};
	};
	return { app, http, post, visit };
}

const ANA = { sub: "ana-1", email: "ana@x.dev", email_verified: true };

describe("a sign-in with a provider over HTTP (#340)", () => {
	test("start, callback, then a protected route with the token (#340)", async () => {
		const { http, post, visit } = build();
		const { set, rest, cookie, answer } = await visit(ANA);
		expect(set).toMatch(/^__Host-oauth=/);
		for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
			expect(set).toContain(part);
		}
		// The page never sees what the cookie holds.
		expect(rest).toEqual({});

		const back = await post("/back", answer, cookie);
		expect(back.status).toBe(200);
		expect(back.headers.get("set-cookie")).toMatch(/^__Host-oauth=;/);
		const {
			item,
			token: access,
			flow,
		} = (await back.json()) as {
			item: { id: string };
			token: string;
			flow?: string;
		};
		expect(item).toMatchObject({ email: ANA.email, plan: "free" });
		expect(flow).toBeUndefined();

		const me = await http.request("/me", {
			headers: { authorization: `Bearer ${access}` },
		});
		expect([me.status, await me.json()]).toEqual([200, { id: item.id }]);
		expect((await http.request("/me")).status).toBe(401);
	});

	test("an answer in another browser, and one without the cookie, is a 401 (#340)", async () => {
		const { app, post, visit } = build();
		const ana = await visit(ANA);
		const other = await visit({ sub: "eve-1" });
		for (const cookie of [undefined, other.cookie]) {
			const refused = await post("/back", ana.answer, cookie);
			expect(refused.status).toBe(401);
		}
		// A cookie in the body is not that of the browser.
		const { cookie, answer } = await visit(ANA);
		const flow = cookie.slice(cookie.indexOf("=") + 1);
		expect((await post("/back", { ...answer, flow })).status).not.toBe(200);
		expect(await app.repositories.Readers.count()).toBe(0);
	});

	test("a tampered state, a replayed code and a token of another application are a 401 (#340)", async () => {
		const { post, visit } = build();
		const tampered = await visit(ANA);
		expect(
			(
				await post(
					"/back",
					{ ...tampered.answer, state: `${tampered.answer.state}x` },
					tampered.cookie,
				)
			).status,
		).toBe(401);

		const { answer, cookie } = await visit(ANA);
		expect((await post("/back", answer, cookie)).status).toBe(200);
		expect((await post("/back", answer, cookie)).status).toBe(401);

		fake.state.twist = { claims: (claims) => ({ ...claims, aud: "other" }) };
		const foreign = await visit(ANA);
		const refused = await post("/back", foreign.answer, foreign.cookie);
		fake.state.twist = {};
		expect(refused.status).toBe(401);
	});

	test("a provider that is down is a 502, which names no secret (#340)", async () => {
		const { post, visit } = build();
		const { answer, cookie } = await visit(ANA);
		fake.state.twist = {
			answer: (path) =>
				path === "/token" ? new Response("broken", { status: 500 }) : undefined,
		};
		const failed = await post("/back", answer, cookie);
		fake.state.twist = {};
		expect(failed.status).toBe(502);
		const body = await failed.text();
		for (const secret of [fake.clientSecret, answer.code, answer.state]) {
			expect(body).not.toContain(secret);
		}
	});

	test("a get does not take the answer (#340)", async () => {
		const { http, visit } = build();
		const { answer, cookie } = await visit(ANA);
		const query = new URLSearchParams(answer);
		const got = await http.request(`/back?${query}`, { headers: { cookie } });
		expect(got.status).toBe(404);
	});
});
