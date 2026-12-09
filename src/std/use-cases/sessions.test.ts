import { describe, expect, test } from "bun:test";
import { jwtOf } from "../../adapters";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	UseCaseUnavailable,
} from "../../index";

// #215: per-device sessions. `sessions: Sessions` is a repository of an entity
// with the `session` record plugin (`subject`, `generation`), given as an
// option of login, refresh and logout. These tests are written before the
// implementation: they fail while `ctx.session` and the option do not exist.

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_SESSIONS_TEST_SECRET" } as const;
process.env[named.env] = secret;

const ana = {
	name: "Ana",
	email: "ana@x.dev",
	password: "S3nha!forte",
};

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, sessionVersion: ctx.integer })),
	{
		change: ["sessionVersion"],
		sensitive: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

// `ctx.session` is the plugin the feature adds; reached through a cast so the
// file runs (and fails at runtime) before the type exists.
function sessionEntity() {
	return class Session extends entityOf(
		blueprintOf(() => ({})),
		{
			name: "Session",
			plugins: (ctx) => [(ctx as unknown as { session: never }).session],
		},
	) {};
}

const base = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;

function build(
	given: { versionFrom?: boolean; sessionActions?: readonly string[] } = {},
) {
	const Session = sessionEntity();
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create", "update", "increment"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		provider: inMemoryProvider(),
		actions: (given.sessionActions ?? [
			"create",
			"findById",
			"increment",
			"delete",
		]) as never,
	});
	const token = given.versionFrom
		? { ...base, versionFrom: "sessionVersion" }
		: base;
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => {
			const c = ctx as unknown as Record<
				string,
				(repository: unknown, options?: unknown) => never
			>;
			return {
				register: ctx.register(Members, {
					as: "member",
					values: { sessionVersion: 0 },
				}),
				login: c.login?.(Members, { as: "member", token, sessions: Sessions }),
				refresh: c.refresh?.(Members, { token, sessions: Sessions }),
				logout: c.logout?.(Members, { sessions: Sessions }),
			} as never;
		},
	});
	return { Auth, Members, Sessions };
}

type Tokens = { token: string; refreshToken: string };
// biome-ignore lint/suspicious/noExplicitAny: the use cases are typed by the feature under test
const run = (Auth: any, name: string, input: unknown): Promise<any> =>
	Auth.run(name, input);

const signIn = async (Auth: unknown) => {
	await run(Auth, "register", ana);
	return () =>
		run(Auth, "login", {
			email: ana.email,
			password: ana.password,
		}) as Promise<Tokens>;
};

const refusal = (promise: Promise<unknown>) =>
	promise.then(
		() => "accepted",
		(error: { readonly name: string }) => error.name,
	);

const payloadOf = (jwt: string): Record<string, unknown> =>
	JSON.parse(Buffer.from(jwt.split(".")[1] as string, "base64url").toString());

describe("sessions: one session per login", () => {
	test("a refresh token is accepted once, and a second use is refused (#215)", async () => {
		const { Auth } = build();
		const login = await (await signIn(Auth))();
		const refreshed = await run(Auth, "refresh", {
			refreshToken: login.refreshToken,
		});
		expect(Object.keys(refreshed).sort()).toEqual(["refreshToken", "token"]);
		expect(
			await refusal(run(Auth, "refresh", { refreshToken: login.refreshToken })),
		).toBe("UseCaseInvalidCredentials");
	});

	test("every refresh token is itself accepted once, down the chain (#215)", async () => {
		const { Auth } = build();
		let current = await (await signIn(Auth))();
		for (let i = 0; i < 3; i++) {
			current = await run(Auth, "refresh", {
				refreshToken: current.refreshToken,
			});
		}
		expect(typeof current.token).toBe("string");
	});

	test("refreshing on one device keeps the other devices' sessions valid (#215)", async () => {
		const { Auth } = build();
		const login = await signIn(Auth);
		const phone = await login();
		const laptop = await login();
		const rotated = await run(Auth, "refresh", {
			refreshToken: phone.refreshToken,
		});
		await run(Auth, "refresh", { refreshToken: rotated.refreshToken });
		// The laptop was not touched by the rotations of the phone.
		const laptopNext = await run(Auth, "refresh", {
			refreshToken: laptop.refreshToken,
		});
		await run(Auth, "refresh", { refreshToken: laptopNext.refreshToken });
	});

	test("logout revokes only the current session (#215)", async () => {
		const { Auth } = build();
		const login = await signIn(Auth);
		const phone = await login();
		const laptop = await login();
		const out = await run(Auth, "logout", {
			refreshToken: phone.refreshToken,
		});
		expect(out).toEqual({ token: "", refreshToken: "" });
		expect(
			await refusal(run(Auth, "refresh", { refreshToken: phone.refreshToken })),
		).toBe("UseCaseInvalidCredentials");
		await run(Auth, "refresh", { refreshToken: laptop.refreshToken });
	});

	test("logout revokes the newest token of the session too, with no caller (#215)", async () => {
		const { Auth } = build();
		const login = await (await signIn(Auth))();
		const next = await run(Auth, "refresh", {
			refreshToken: login.refreshToken,
		});
		// No caller is given: only the refresh token says which session ends.
		await run(Auth, "logout", { refreshToken: next.refreshToken });
		expect(
			await refusal(run(Auth, "refresh", { refreshToken: next.refreshToken })),
		).toBe("UseCaseInvalidCredentials");
	});

	test("logout with an invalid refresh token changes nothing and still answers empty tokens (#215)", async () => {
		const { Auth } = build();
		const login = await signIn(Auth);
		const device = await login();
		for (const refreshToken of ["nope", "", device.token]) {
			expect(await run(Auth, "logout", { refreshToken })).toEqual({
				token: "",
				refreshToken: "",
			});
		}
		await run(Auth, "refresh", { refreshToken: device.refreshToken });
	});

	test("logout requires the refreshToken in its input (#215)", async () => {
		const { Auth } = build();
		await signIn(Auth);
		expect(await refusal(run(Auth, "logout", {}))).not.toBe("accepted");
	});
});

describe("sessions: reuse detection", () => {
	test("reuse of a rotated token revokes the whole family (#215)", async () => {
		const { Auth } = build();
		const login = await signIn(Auth);
		const phone = await login();
		const laptop = await login();
		const second = await run(Auth, "refresh", {
			refreshToken: phone.refreshToken,
		});
		const third = await run(Auth, "refresh", {
			refreshToken: second.refreshToken,
		});
		// The first token is stolen and used again.
		expect(
			await refusal(run(Auth, "refresh", { refreshToken: phone.refreshToken })),
		).toBe("UseCaseInvalidCredentials");
		// Every token that descends from the login is refused, the newest too.
		for (const descendant of [second, third]) {
			expect(
				await refusal(
					run(Auth, "refresh", { refreshToken: descendant.refreshToken }),
				),
			).toBe("UseCaseInvalidCredentials");
		}
		// Another login (another family) is not touched.
		await run(Auth, "refresh", { refreshToken: laptop.refreshToken });
	});

	test("two concurrent refreshes of one token end the family, with no grace (#215)", async () => {
		const { Auth } = build();
		const login = await signIn(Auth);
		const phone = await login();
		const laptop = await login();
		const results = await Promise.allSettled(
			Array.from({ length: 2 }, () =>
				run(Auth, "refresh", { refreshToken: phone.refreshToken }),
			),
		);
		const rejected = results.filter((result) => result.status === "rejected");
		expect(rejected.length).toBeGreaterThanOrEqual(1);
		for (const result of rejected) {
			expect((result as PromiseRejectedResult).reason.name).toBe(
				"UseCaseInvalidCredentials",
			);
		}
		// Whatever token the winner (if any) was given is refused: the family is gone.
		for (const result of results) {
			if (result.status === "fulfilled") {
				expect(
					await refusal(
						run(Auth, "refresh", { refreshToken: result.value.refreshToken }),
					),
				).toBe("UseCaseInvalidCredentials");
			}
		}
		await run(Auth, "refresh", { refreshToken: laptop.refreshToken });
	});

	test("a refresh token issued without a session is refused by a refresh with sessions (#215)", async () => {
		const { Auth } = build();
		await signIn(Auth);
		const plain = await jwtOf({ secret, issuer: "blog" }).sign(
			{ subject: "someone" },
			{ expiresIn: 3600, use: "refresh:Member" },
		);
		expect(await refusal(run(Auth, "refresh", { refreshToken: plain }))).toBe(
			"UseCaseInvalidCredentials",
		);
	});

	test("with versionFrom as well, a version increment ends every session (#215)", async () => {
		const { Auth, Members } = build({ versionFrom: true });
		const login = await signIn(Auth);
		const phone = await login();
		const laptop = await login();
		const found = await Members.findByEmail(ana.email);
		await Members.increment((found as { id: string }).id, {
			sessionVersion: 1,
		});
		for (const device of [phone, laptop]) {
			expect(
				await refusal(
					run(Auth, "refresh", { refreshToken: device.refreshToken }),
				),
			).toBe("UseCaseInvalidCredentials");
		}
	});
});

describe("sessions: the refresh token", () => {
	test("carries a jti and leaks nothing sensitive (#215)", async () => {
		const { Auth } = build();
		const login = await (await signIn(Auth))();
		const refreshed = await run(Auth, "refresh", {
			refreshToken: login.refreshToken,
		});
		const first = payloadOf(login.refreshToken);
		const second = payloadOf(refreshed.refreshToken);
		expect(typeof first.jti).toBe("string");
		expect(typeof second.jti).toBe("string");
		expect(first.jti).not.toBe(second.jti);
		for (const payload of [first, second]) {
			const text = JSON.stringify(payload);
			expect(text).not.toContain(ana.password);
			expect(text).not.toContain(ana.email);
			expect(text).not.toContain("argon2");
		}
	});

	test("a refusal does not echo the token or the session (#215)", async () => {
		const { Auth } = build();
		const login = await (await signIn(Auth))();
		await run(Auth, "refresh", { refreshToken: login.refreshToken });
		const error = await run(Auth, "refresh", {
			refreshToken: login.refreshToken,
		}).then(
			() => undefined,
			(thrown: Error & { toJSON?: () => unknown }) => thrown,
		);
		expect(error).toBeDefined();
		const text = JSON.stringify({
			message: error?.message,
			json: error?.toJSON?.(),
		});
		expect(text).not.toContain(login.refreshToken);
		expect(text).not.toContain(String(payloadOf(login.refreshToken).sid));
	});
});

describe("sessions: declaration", () => {
	test("rotate together with sessions throws UseCaseUnavailable (#215)", () => {
		const { Sessions, Members } = build();
		const make = () =>
			(
				StdUseCases.context as unknown as Record<
					string,
					(repository: unknown, options?: unknown) => unknown
				>
			).refresh?.(Members, {
				token: { ...base, versionFrom: "sessionVersion", rotate: true },
				sessions: Sessions,
			});
		expect(make).toThrow(UseCaseUnavailable);
	});

	test("a sessions repository missing an action throws UseCaseUnavailable (#215)", () => {
		expect(() => build({ sessionActions: ["create", "findById"] })).toThrow(
			UseCaseUnavailable,
		);
	});
});

describe("sessions: without the option", () => {
	test("tokens and steps are unchanged: the version rotates, logout takes no input (#215)", async () => {
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create", "update", "increment"],
		});
		const token = { ...base, versionFrom: "sessionVersion", rotate: true };
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Members, {
					as: "member",
					values: { sessionVersion: 0 },
				}),
				login: ctx.login(Members, { as: "member", token }),
				refresh: ctx.refresh(Members, { token }),
				logout: ctx.logout(Members, {
					token,
					owner: { key: "id", context: "userId" },
				}),
			}),
		});
		const { member } = await Auth.run("register", ana);
		const login = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		const other = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		const claims = payloadOf(login.refreshToken);
		expect(claims.ver).toBe(0);
		expect(claims).not.toHaveProperty("sid");
		expect(claims).not.toHaveProperty("gen");
		await Auth.run("refresh", { refreshToken: login.refreshToken });
		const refused = (refreshToken: string) =>
			Auth.run("refresh", { refreshToken }).then(
				() => "accepted",
				(error: { readonly name: string }) => error.name,
			);
		expect(await refused(login.refreshToken)).toBe("UseCaseInvalidCredentials");
		// rotate ends the sessions of the other devices through the version.
		expect(await refused(other.refreshToken)).toBe("UseCaseInvalidCredentials");
		expect((await Members.findById(member.id))?.sessionVersion).toBe(1);
		// logout keeps taking no input.
		expect(
			await Auth.run("logout", {}, { context: { userId: member.id } }),
		).toEqual({ token: "", refreshToken: "" });
	});
});

describe("sessions: what logout and the declaration refuse", () => {
	test("logout does not end a session for a token signed with another secret (#215)", async () => {
		const { Auth } = build();
		const device = await (await signIn(Auth))();
		const claims = payloadOf(device.refreshToken);
		const forged = await jwtOf({
			secret: "another-secret-of-at-least-thirty-two-chars",
			issuer: "blog",
		}).sign(
			{
				subject: String(claims.sub),
				claims: { sid: claims.sid as string, gen: claims.gen as number },
			},
			{ expiresIn: 3600, use: "refresh:Member" },
		);
		expect(await run(Auth, "logout", { refreshToken: forged })).toEqual({
			token: "",
			refreshToken: "",
		});
		await run(Auth, "refresh", { refreshToken: device.refreshToken });
	});

	test("sessions needs token.refresh, and a repository of an entity with the session plugin (#215)", () => {
		const { Sessions, Members } = build();
		const context = StdUseCases.context as unknown as Record<
			string,
			(repository: unknown, options?: unknown) => unknown
		>;
		const { refresh: _, ...noRefresh } = base;
		expect(() =>
			context.login?.(Members, { token: noRefresh, sessions: Sessions }),
		).toThrow(UseCaseUnavailable);
		expect(() =>
			context.login?.(Members, { token: base, sessions: Members }),
		).toThrow(UseCaseUnavailable);
		expect(() => context.logout?.(Members, { sessions: {} })).toThrow(
			UseCaseUnavailable,
		);
	});
});
