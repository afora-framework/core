import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { stepOf, totpOf } from "../../../src/core/auth/totp";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// A code, a recovery code and a challenge work once (#668): what holds that is
// the conditional write of a versioned row, which only a store shows.

process.env.AFORA_DRIZZLE_FACTOR_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const token = { secret: { env: "AFORA_DRIZZLE_FACTOR_SECRET" } } as const;
const PASSWORD = "S3nha!forte";

type Provider = ReturnType<typeof drizzleProvider>;

function declareFactor() {
	return class Factor extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Factor", versioned: true, plugins: (ctx) => [ctx.secondFactor] },
	) {};
}

function build(provider: Provider) {
	// Classes of its own: what signs in to an entity is known by its class.
	class User extends entityOf(
		blueprintOf(() => ({})),
		{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
	) {}
	const Factor = declareFactor();
	const Users = repositoryOf({
		entity: User,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create"],
	});
	const Factors = repositoryOf({
		entity: Factor,
		provider,
		actions: ["findBySubject", "findByChallenge", "create", "update"],
	});
	const mine = {
		factors: Factors,
		attempts: { max: 10, window: { minutes: 15 } },
		owner: { key: "id", context: "userId" },
	} as const;
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Users),
			login: ctx.login(Users, { token, factors: Factors }),
			verify: ctx.loginVerify(Users, {
				token,
				factors: Factors,
				attempts: mine.attempts,
			}),
			start: ctx.totpStart(Users, { ...mine, issuer: "Shop" }),
			confirm: ctx.totpConfirm(Users, mine),
			stop: ctx.totpStop(Users, mine),
			codes: ctx.totpRecovery(Users, mine),
		}),
	});
	const enrol = async () => {
		const ana = { email: "ana@x.dev", password: PASSWORD };
		const { item } = await Auth.run("register", ana);
		const own = { context: { userId: item.id } };
		const mine = { id: item.id, currentPassword: PASSWORD };
		const { secret } = await Auth.run("start", mine, own);
		const code = await totpOf(secret, stepOf(Date.now()));
		const { recoveryCodes } = await Auth.run(
			"confirm",
			{ id: item.id, code },
			own,
		);
		const challengeOf = async () =>
			(await Auth.run("login", ana)).challenge as string;
		return { own, mine, codes: [...recoveryCodes], challengeOf };
	};
	return { Auth, enrol };
}

const kept = async (calls: readonly Promise<unknown>[]) => {
	const ends = await Promise.allSettled(calls);
	for (const end of ends) {
		if (end.status === "rejected") {
			expect(end.reason.name).toBe("UseCaseInvalidCredentials");
		}
	}
	return ends.filter(({ status }) => status === "fulfilled").length;
};

async function once(provider: Provider) {
	const { Auth, enrol } = build(provider);
	const { own, mine, codes, challengeOf } = await enrol();
	const [one = "", two = "", three = ""] = codes;
	// One challenge with two codes, then one code twice.
	const challenge = await challengeOf();
	expect(
		await kept(
			[one, two].map((code) => Auth.run("verify", { challenge, code })),
		),
	).toBe(1);
	const next = await challengeOf();
	expect(
		await kept([
			Auth.run("verify", { challenge: next, code: three }),
			Auth.run("codes", { ...mine, code: three }, own),
			Auth.run("codes", { ...mine, code: three }, own),
		]),
	).toBe(1);
	// The codes were replaced, or the third used: either way it is spent.
	await expect(
		Auth.run("verify", { challenge: await challengeOf(), code: three }),
	).rejects.toMatchObject({ name: "UseCaseInvalidCredentials" });
}

/** Twelve right passwords at once: each gets a challenge, or a 409 to repeat. */
async function crowded(provider: Provider) {
	const { Auth, enrol } = build(provider);
	const { codes, challengeOf } = await enrol();
	const ends = await Promise.allSettled(
		Array.from({ length: 12 }, () => challengeOf()),
	);
	for (const end of ends) {
		if (end.status === "rejected") {
			expect(end.reason.name).toBe("RepositoryConcurrencyConflict");
		} else expect(end.value).toBeString();
	}
	expect(ends.some(({ status }) => status === "fulfilled")).toBe(true);
	const challenge = await challengeOf();
	await Auth.run("verify", { challenge, code: codes[0] as string });
}

/** Two first calls at once make one row, and one secret of the two counts. */
async function started(provider: Provider) {
	const { Auth } = build(provider);
	const ana = { email: "ana@x.dev", password: PASSWORD };
	const { item } = await Auth.run("register", ana);
	const own = { context: { userId: item.id } };
	const start = () =>
		Auth.run("start", { id: item.id, currentPassword: PASSWORD }, own);
	const made = await Promise.all([start(), start()]);
	const confirms: unknown[] = [];
	for (const { secret } of made) {
		const code = await totpOf(secret, stepOf(Date.now()));
		confirms.push(
			await Auth.run("confirm", { id: item.id, code }, own).then(
				() => true,
				() => false,
			),
		);
	}
	expect(confirms.filter(Boolean)).toHaveLength(1);
}

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const tableOf = (json: string) =>
	`CREATE TABLE factor (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer NOT NULL, subject text NOT NULL UNIQUE, secret text, pending text, "pendingSeal" text, "pendingUntil" text, step integer NOT NULL, recovery ${json}, challenge text NOT NULL UNIQUE, "challengeSeal" text, "challengeUntil" text, "confirmedAt" text)`;
const stores = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(tableOf("text"));
		return drizzleSqlite(sqlite);
	},
	postgres: async () => {
		const client = new PGlite();
		clients.push(client);
		await client.exec(tableOf("jsonb"));
		return drizzlePglite(client);
	},
} satisfies Record<string, () => Promise<unknown>>;

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`a second factor on ${dialect}`, () => {
		const providerOf = async () =>
			drizzleProvider({
				db: (await stores[dialect]()) as DrizzleProviderOptions["db"],
				tables: { Factor: drizzleTableOf(declareFactor(), { dialect }) },
			});
		test("a challenge and a recovery code work once, by calls at once (#668)", async () =>
			once(await providerOf()));
		test("twelve sign-ins at once end in a challenge or a conflict (#668)", async () =>
			crowded(await providerOf()));
		test("two first calls at once leave one secret (#668)", async () =>
			started(await providerOf()));
	});
}
