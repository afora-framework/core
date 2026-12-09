import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { Hono } from "hono";
import { hono } from "../src/index";

// #193/#215: `auth.check` on the hono sink, a per-request check of the version
// the access token carries against the entity. Written before the implementation.

const named = { env: "AFORA_HONO_AUTH_CHECK_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, sessionVersion: ctx.integer })),
	{
		change: ["sessionVersion"],
		sensitive: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };
const token = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
	scopes: ["self"],
	versionFrom: "sessionVersion",
} as const;

function build(check: boolean, repository?: unknown) {
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create", "increment"],
	});
	class Me extends useCaseOf({
		name: "Me",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		context: blueprintOf((ctx) => ({ id: ctx.string })),
		route: { method: "get", path: "/me" },
		access: { scopes: ["self"], context: { id: "subject" } },
	}) {
		override async execute() {
			return { ...this.context };
		}
	}
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, {
				as: "member",
				values: { sessionVersion: 0 },
				route: { method: "post", path: "/users", status: 201 },
			}),
			login: ctx.login(Members, {
				as: "member",
				token,
				route: { method: "post", path: "/login" },
			}),
			me: Me,
		}),
	});
	const options = {
		auth: {
			jwt: { secret: named, issuer: "blog" },
			...(check
				? {
						check: {
							repository: "Members",
							versionFrom: "sessionVersion",
						},
					}
				: {}),
		},
	};
	const app = outputOf({
		name: "Api",
		commands: [Auth],
		pipe: [
			hono(
				options as never,
				{
					// `hooks.repositories` is a name picked by these tests: the
					// options are JSON, `check.repository` names one of these.
					repositories: { Members: repository ?? Members },
				} as never,
			),
		],
	}).build() as Hono;
	return { app, Members };
}

const json = (body: unknown) => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

async function signedIn(check: boolean, repository?: unknown) {
	const { app, Members } = build(check, repository);
	await app.request("/users", json(ana));
	const login = (await (
		await app.request(
			"/login",
			json({ email: ana.email, password: ana.password }),
		)
	).json()) as { member: { id: string }; token: string };
	return {
		app,
		Members,
		id: login.member.id as string,
		headers: { authorization: `Bearer ${login.token}` },
	};
}

describe("hono sink: auth.check (#193)", () => {
	test("a token whose version changed after issue is refused with 401 on the next request (#193)", async () => {
		const { app, headers, Members, id } = await signedIn(true);
		expect((await app.request("/me", { headers })).status).toBe(200);
		await Members.increment(id, { sessionVersion: 1 });
		const refused = await app.request("/me", { headers });
		expect(refused.status).toBe(401);
		expect(await refused.json()).toMatchObject({ title: "Unauthenticated" });
	});

	test("without auth.check the same token is still accepted (guard) (#193)", async () => {
		const { app, headers, Members, id } = await signedIn(false);
		await Members.increment(id, { sessionVersion: 1 });
		expect((await app.request("/me", { headers })).status).toBe(200);
	});

	test("an error of the check answers 401, not 500 (#193)", async () => {
		const failing = {
			findById: async () => {
				throw new Error("connection to db-7.internal refused");
			},
		};
		const { app, headers } = await signedIn(true, failing);
		const refused = await app.request("/me", { headers });
		expect(refused.status).toBe(401);
		expect(await refused.text()).not.toContain("db-7.internal");
	});
});
