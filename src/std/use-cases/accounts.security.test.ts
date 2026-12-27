import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	Key,
	repositoryOf,
	Serial,
	StdUseCases,
	Uuid,
} from "../../index";

const ctx = StdUseCases.context;
const secret = { env: "AFORA_ACCOUNTS_SECURITY_TEST_SECRET" } as const;
const refresh = { expiresIn: 86_400 } as const;
const plain = { secret, refresh } as const;
const versioned = { ...plain, versionFrom: "sessionVersion" } as const;
const attempts = { max: 5, window: { minutes: 15 } } as const;

const WRONG = [
	{ attempts: { max: 0, window: { minutes: 15 }, by: "email" } },
	{ access: { scopes: 1 } },
];

const IDS = { Key, Serial, Uuid } as const;

/** The accounts of a new entity: what signs in to one is known by its class. */
function accountsOf(id?: keyof typeof IDS) {
	class Account extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{
			name: "Account",
			...(id === undefined ? {} : { id: IDS[id] as typeof Uuid }),
			versioned: true,
			change: ["sessionVersion"],
			sensitive: ["sessionVersion"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	return repositoryOf({
		entity: Account,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "update", "patch", "increment"],
	});
}

class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const Links = repositoryOf({
	entity: Link,
	actions: ["findByDigest", "update"],
});
const finishOf = (
	Accounts: ReturnType<typeof accountsOf>,
	versionFrom = "sessionVersion" as const,
) =>
	ctx.passwordResetFinish(Accounts, {
		links: Links,
		token: { versionFrom },
		job: "send",
	});

describe("the token version of a password reset", () => {
	const REFUSED = "give both the same token.versionFrom";

	test("SEC-111: every use case that gives refresh tokens is compared, those of one name too", () => {
		for (const order of [
			[plain, versioned],
			[versioned, plain],
		]) {
			const Accounts = accountsOf();
			for (const token of order) ctx.refresh(Accounts, { token });
			expect(() => finishOf(Accounts)).toThrow(REFUSED);
		}
	});

	test("SEC-111: one declared after the reset is compared with it", () => {
		const Accounts = accountsOf();
		finishOf(Accounts);
		ctx.refresh(Accounts, { token: versioned });
		expect(() => ctx.refresh(Accounts, { token: plain })).toThrow(REFUSED);
	});

	test("SEC-111: a declaration that was refused leaves nothing for the corrected one", () => {
		const Accounts = accountsOf();
		// Refused by the plugin, then by the use case made of what it gives.
		for (const wrong of WRONG) {
			expect(() =>
				ctx.login(Accounts, { token: plain, ...wrong } as never),
			).toThrow();
		}
		finishOf(Accounts);
		ctx.login(Accounts, { token: versioned });
	});
});

function factorOf() {
	class Factor extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Factor", versioned: true, plugins: (ctx) => [ctx.secondFactor] },
	) {}
	return () =>
		repositoryOf({
			entity: Factor,
			provider: inMemoryProvider(),
			actions: ["findBySubject", "findByChallenge", "create", "update"],
		});
}

describe("the second factors of two entities of accounts", () => {
	test("SEC-112: two repositories of one entity of factors are refused", () => {
		const factors = factorOf();
		ctx.login(accountsOf("Serial"), { token: plain, factors: factors() });
		const Others = accountsOf("Serial");
		expect(() =>
			ctx.login(Others, { token: plain, factors: factors() }),
		).toThrow(/an entity each/);
		ctx.login(Others, { token: plain, factors: factorOf()() });
	});

	test("SEC-112: two repositories of it for one entity of accounts are not", () => {
		const factors = factorOf();
		const Accounts = accountsOf("Serial");
		ctx.login(Accounts, { token: plain, factors: factors() });
		ctx.loginVerify(Accounts, { token: plain, factors: factors(), attempts });
	});

	test("SEC-112: a declaration that was refused leaves nothing for the corrected one", () => {
		const factors = factorOf();
		const Accounts = accountsOf();
		for (const wrong of WRONG) {
			expect(() =>
				ctx.login(Accounts, {
					token: plain,
					factors: factors(),
					...wrong,
				} as never),
			).toThrow();
		}
		ctx.login(Accounts, { token: plain });
		ctx.login(accountsOf(), { token: plain, factors: factors() });
	});
});

describe("the sessions of two entities of accounts", () => {
	const sessionsOf = () => {
		class Device extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Device", plugins: (ctx) => [ctx.session] },
		) {}
		return () =>
			repositoryOf({
				entity: Device,
				provider: inMemoryProvider(),
				actions: ["create", "findById", "increment", "delete", "findMany"],
			});
	};

	test.each([
		["Serial", "Serial"],
		["Key", "Key"],
		["Serial", "Key"],
		["Key", undefined],
	] as const)(
		"SEC-112: ids that may be the same (%p, %p) are refused",
		(one, other) => {
			const sessions = sessionsOf();
			ctx.login(accountsOf(one), { token: plain, sessions: sessions() });
			const Others = accountsOf(other);
			for (const declare of [
				() => ctx.login(Others, { token: plain, sessions: sessions() }),
				() => ctx.changePassword(Others, { sessions: sessions() }),
			]) {
				expect(declare).toThrow(/an entity each/);
			}
			ctx.login(Others, { token: plain, sessions: sessionsOf()() });
		},
	);

	test.each([
		[undefined, undefined],
		[undefined, "Uuid"],
		["Serial", "Uuid"],
	] as const)(
		"SEC-112: ids that are never the same (%p, %p) may share them",
		(one, other) => {
			const sessions = sessionsOf()();
			ctx.login(accountsOf(one), { token: plain, sessions });
			ctx.login(accountsOf(other), { token: plain, sessions });
		},
	);
});
