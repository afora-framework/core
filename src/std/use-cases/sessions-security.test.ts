import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

const named = { env: "AFORA_SESSIONS_SECURITY_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";

const token = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;

const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };

function build() {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Session extends entityOf(
		blueprintOf(() => ({})),
		{
			plugins: (ctx) => [ctx.session],
		},
	) {}
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "increment", "delete"],
	});
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, { as: "member" }),
			login: ctx.login(Members, { as: "member", token, sessions: Sessions }),
			refresh: ctx.refresh(Members, { token, sessions: Sessions }),
			// A refresh of the same entity and secret declared without sessions.
			legacyRefresh: ctx.refresh(Members, { token }),
			logout: ctx.logout(Members, { sessions: Sessions }),
		}),
	});
	return Auth;
}

const refusal = (promise: Promise<unknown>) =>
	promise.then(
		() => "accepted",
		(error: { readonly name: string }) => error.name,
	);

describe("sessions: a refresh without sessions (SEC-58)", () => {
	test("refuses a refresh token that names a session, so its one use cannot be skipped (SEC-58)", async () => {
		const Auth = build();
		await Auth.run("register", ana);
		const { refreshToken } = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		expect(await refusal(Auth.run("legacyRefresh", { refreshToken }))).not.toBe(
			"accepted",
		);
		// The session itself is left as it was.
		expect(await refusal(Auth.run("refresh", { refreshToken }))).toBe(
			"accepted",
		);
	});

	test("refuses the token of a session ended by logout (SEC-58)", async () => {
		const Auth = build();
		await Auth.run("register", ana);
		const { refreshToken } = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		await Auth.run("logout", { refreshToken });
		expect(await refusal(Auth.run("refresh", { refreshToken }))).not.toBe(
			"accepted",
		);
		expect(await refusal(Auth.run("legacyRefresh", { refreshToken }))).not.toBe(
			"accepted",
		);
	});
});

describe("sessions: a logout with nothing to verify by (SEC-59)", () => {
	test("throws UseCaseUnavailable rather than answering as if it ended the session (SEC-59)", async () => {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ plugins: (ctx) => [ctx.authenticatable] },
		) {}
		class Session extends entityOf(
			blueprintOf(() => ({})),
			{
				plugins: (ctx) => [ctx.session],
			},
		) {}
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create"],
		});
		const Sessions = repositoryOf({
			entity: Session,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "increment", "delete"],
		});
		// A process that declares the logout but no login or refresh of it.
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				logout: ctx.logout(Members, { sessions: Sessions }),
			}),
		});
		expect(await refusal(Auth.run("logout", { refreshToken: "a.b.c" }))).toBe(
			"UseCaseUnavailable",
		);
	});
});
