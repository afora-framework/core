import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// The writes of a password reset (#666) rest on the conditions the store checks.

process.env.AFORA_RESET_STORE_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: { env: "AFORA_RESET_STORE_SECRET" },
	refresh: { expiresIn: 3600 },
	versionFrom: "sessionVersion",
	rotate: true,
} as const;

class User extends entityOf(
	blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
	{
		name: "User",
		versioned: true,
		sensitive: ["sessionVersion"],
		change: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const Mail = serviceOf<{ send(message: { text: string }): Promise<unknown> }>(
	"mail",
);

type Provider = ReturnType<typeof drizzleProvider>;

/** `between.first` runs right before the next patch of an account. */
async function build(base: Provider) {
	const between: { first?: (() => Promise<unknown>) | undefined } = {};
	const provider = {
		...base,
		patch: async (...args: Parameters<NonNullable<Provider["patch"]>>) => {
			const { first } = between;
			between.first = undefined;
			await first?.();
			return base.patch?.(...args);
		},
	} as Provider;
	const Users = repositoryOf({
		entity: User,
		provider,
		actions: [
			"findById",
			"findByEmail",
			"create",
			"patch",
			"update",
			"increment",
		],
	});
	const Links = repositoryOf({
		entity: Link,
		provider,
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const texts: string[] = [];
	const SendReset = StdUseCases.context.passwordResetSend(Users, {
		name: "SendReset",
		links: Links,
		mail: Mail,
		url: "https://app.example/reset",
	});
	const App = applicationOf({
		name: "reset-store",
		provider: inMemoryProvider(),
		entities: { User, Link, Delivery },
		repositories: { Users, Links, Deliveries },
		useCases: { SendReset },
		commands: {
			Access: commandOf({
				name: "Access",
				useCases: (ctx) => ({
					register: ctx.register(Users, { values: { sessionVersion: 0 } }),
					login: ctx.login(Users, { token }),
					refresh: ctx.refresh(Users, { token }),
					start: ctx.passwordResetStart(Users, {
						job: "sendReset",
						attempts: { max: 50, window: { minutes: 15 }, by: "email" },
					}),
					finish: ctx.passwordResetFinish(Users, {
						links: Links,
						token,
						job: "sendReset",
					}),
				}),
			}),
		},
		services: {
			mail: () => ({
				send: async ({ text }: { text: string }) => void texts.push(text),
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReset: { run: SendReset } },
	});
	const { Access } = App.commands;
	const email = "ana@x.dev";
	await Access.run("register", { email, password: "S3nha!antiga" });
	const ask = async () => {
		await Access.run("start", { email });
		await App.deliveries.drain();
		return texts.at(-1)?.match(/#token=([\w-]+)/)?.[1] as string;
	};
	const finish = (secret: string, password: string) =>
		Access.run("finish", { token: secret, password }).then(
			() => "done",
			(error: Error) => error.name,
		);
	const login = (password: string) => Access.run("login", { email, password });
	const refresh = (refreshToken: string) =>
		Access.run("refresh", { refreshToken });
	const accounts = App.repositories.Users;
	return { accounts, between, ask, finish, login, refresh };
}

const REFUSED = "UseCaseInvalidCredentials";
const nameOf = (error: Error) => error.name;

async function usedOnce(provider: Provider) {
	const { ask, finish, login } = await build(provider);
	const secret = await ask();
	const passwords = [1, 2, 3, 4].map((n) => `S3nha!nova${n}`);
	const answers = await Promise.all(
		passwords.map((password) => finish(secret, password)),
	);
	expect([...answers].sort()).toEqual([REFUSED, REFUSED, REFUSED, "done"]);
	const won = passwords[answers.indexOf("done")] as string;
	expect((await login(won)).item.email).toBe("ana@x.dev");
	expect(await finish(secret, "Outr4!senha")).toBe(REFUSED);
}

async function endsSessions(provider: Provider) {
	const { ask, finish, login, refresh, between } = await build(provider);
	const before = await login("S3nha!antiga");
	const secret = await ask();
	let rotated = before;
	between.first = async () => {
		rotated = { ...before, ...(await refresh(before.refreshToken)) };
	};
	expect(await finish(secret, "S3nha!nova")).toBe("done");
	expect(rotated).not.toBe(before);
	for (const { refreshToken } of [before, rotated]) {
		expect(await refresh(refreshToken).catch(nameOf)).toBe(REFUSED);
	}
	const after = await login("S3nha!nova");
	expect(typeof (await refresh(after.refreshToken)).token).toBe("string");
}

async function holds(provider: Provider) {
	const { accounts, ask, finish, login } = await build(provider);
	const secret = await ask();
	const read = await accounts.findByEmail("ana@x.dev");
	if (!read) throw new Error("no account");
	expect(await finish(secret, "S3nha!nova")).toBe("done");
	await read.change.sessionVersion(0);
	expect(await accounts.update(read).then(() => "written", nameOf)).toBe(
		"RepositoryConcurrencyConflict",
	);
	expect((await login("S3nha!nova")).item.email).toBe("ana@x.dev");
}

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const IDENTITY = `id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text`;
const TABLES = [
	`CREATE TABLE users (${IDENTITY}, version integer, email text NOT NULL UNIQUE, password text NOT NULL, "sessionVersion" integer NOT NULL)`,
	`CREATE TABLE link (${IDENTITY}, version integer, purpose text NOT NULL, subject text NOT NULL, slot text NOT NULL UNIQUE, email text NOT NULL, digest text NOT NULL UNIQUE, "requestedAt" text NOT NULL, "expiresAt" text NOT NULL, uses integer NOT NULL, seal text)`,
];

const stores = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		for (const table of TABLES) sqlite.run(table);
		return drizzleSqlite(sqlite);
	},
	postgres: async () => {
		const client = new PGlite();
		clients.push(client);
		for (const table of TABLES) await client.exec(table);
		return drizzlePglite(client);
	},
} satisfies Record<string, () => Promise<unknown>>;

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`a password reset on ${dialect}`, () => {
		const providerOf = async () =>
			drizzleProvider({
				db: (await stores[dialect]()) as DrizzleProviderOptions["db"],
				tables: {
					User: drizzleTableOf(User, { dialect, name: "users" }),
					Link: drizzleTableOf(Link, { dialect }),
				},
			});
		test("of several uses at once, one sets the password (#666)", async () =>
			usedOnce(await providerOf()));
		test("every refresh token issued before is refused, one that rotates meanwhile too (#666)", async () =>
			endsSessions(await providerOf()));
		test("a write of the account that read it before does not undo it (#666)", async () =>
			holds(await providerOf()));
	});
}
