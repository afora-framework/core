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

// The writes of a proven email (#667) rest on the conditions the store checks
// and on its unique index.

class User extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "User",
		versioned: true,
		plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
	},
) {}
class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const Mail = serviceOf<{
	send(message: { to: string; text: string }): Promise<unknown>;
}>("mail");

type Provider = ReturnType<typeof drizzleProvider>;
const PASSWORD = "S3nha!antiga";
const REFUSED = "UseCaseInvalidCredentials";

/** `between.first` runs right before the next write of an account. */
async function build(base: Provider) {
	const between: { first?: (() => Promise<unknown>) | undefined } = {};
	const interrupted = async () => {
		const { first } = between;
		between.first = undefined;
		await first?.();
	};
	const provider = {
		...base,
		patch: async (...args: Parameters<NonNullable<Provider["patch"]>>) => {
			await interrupted();
			return base.patch?.(...args);
		},
		update: async (...args: Parameters<Provider["update"]>) => {
			if (args[0].entity === User) await interrupted();
			return base.update(...args);
		},
	} as Provider;
	const Users = repositoryOf({
		entity: User,
		provider,
		actions: ["findById", "findByEmail", "create", "patch", "update"],
	});
	const Links = repositoryOf({
		entity: Link,
		provider,
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const outbox: { to: string; text: string }[] = [];
	const SendVerification = StdUseCases.context.emailVerifySend(Users, {
		name: "SendVerification",
		links: Links,
		mail: Mail,
		url: "https://app.example/verify",
	});
	const attempts = {
		max: 50,
		window: { minutes: 15 },
		by: "email",
	} as const;
	const few = { ...attempts, max: 10 };
	const App = applicationOf({
		name: "verify-store",
		provider: inMemoryProvider(),
		entities: { User, Link, Delivery },
		repositories: { Users, Links, Deliveries },
		useCases: { SendVerification },
		commands: {
			Access: commandOf({
				name: "Access",
				useCases: (ctx) => ({
					register: ctx.register(Users, { omit: ["emailVerifiedAt"] }),
					start: ctx.emailVerifyStart(Users, {
						job: "sendVerification",
						attempts,
					}),
					finish: ctx.emailVerifyFinish(Users, { links: Links }),
					change: ctx.changeEmail(Users, {
						job: "sendVerification",
						attempts: few,
						owner: { key: "id", context: "userId" },
					}),
				}),
			}),
		},
		services: {
			mail: () => ({
				send: async (message: { to: string; text: string }) =>
					void outbox.push(message),
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendVerification: { run: SendVerification } },
	});
	const { Access } = App.commands;
	const signUp = async (email: string) =>
		(await Access.run("register", { email, password: PASSWORD })).item;
	/** The token sent to `email` by the job of `call`. */
	const sentTo = async (email: string, call: Promise<unknown>) => {
		await call;
		await App.deliveries.drain();
		return outbox
			.findLast(({ to }) => to === email)
			?.text.match(/#token=([\w-]+)/)?.[1] as string;
	};
	const finish = (token: string) =>
		Access.run("finish", { token }).then(
			() => "done",
			(error: Error) => error.name,
		);
	const { Users: accounts } = App.repositories;
	const accountOf = (id: string) => accounts.findById(id);
	return { accounts, Access, between, signUp, sentTo, finish, accountOf };
}

async function usedOnce(provider: Provider) {
	const { Access, signUp, sentTo, finish, accountOf } = await build(provider);
	const { id } = await signUp("ana@x.dev");
	expect((await accountOf(id))?.isEmailVerified).toBe(false);
	const token = await sentTo(
		"ana@x.dev",
		Access.run("start", { email: "ana@x.dev" }),
	);
	const answers = await Promise.all([1, 2, 3, 4].map(() => finish(token)));
	expect(answers.sort()).toEqual([REFUSED, REFUSED, REFUSED, "done"]);
	expect((await accountOf(id))?.isEmailVerified).toBe(true);
}

async function changes(provider: Provider) {
	const { accounts, Access, between, signUp, sentTo, finish, accountOf } =
		await build(provider);
	const { id } = await signUp("ana@x.dev");
	const change = (email: string) =>
		sentTo(
			email,
			Access.run(
				"change",
				{ id, email, currentPassword: PASSWORD },
				{ context: { userId: id } },
			),
		);
	const lost = await change("eva@x.dev");
	// Taken between the read and the write: only the unique index sees it.
	between.first = () => signUp("eva@x.dev");
	expect(await finish(lost)).toBe(REFUSED);
	expect(await accountOf(id)).toMatchObject({ email: "ana@x.dev" });
	expect((await accountOf(id))?.isEmailVerified).toBe(false);
	const token = await change("bia@x.dev");
	expect((await accountOf(id))?.email).toBe("ana@x.dev");
	const read = await accountOf(id);
	const answers = await Promise.all([1, 2, 3].map(() => finish(token)));
	// A write of the account that read it before does not put the old one back.
	const late = read && accounts.update(read);
	expect(await late?.catch((error: Error) => error.name)).toBe(
		"RepositoryConcurrencyConflict",
	);
	expect(answers.sort()).toEqual([REFUSED, REFUSED, "done"]);
	expect((await accountOf(id))?.email).toBe("bia@x.dev");
	expect((await accountOf(id))?.isEmailVerified).toBe(true);
}

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const IDENTITY = `id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text`;
const TABLES = [
	`CREATE TABLE users (${IDENTITY}, version integer, email text NOT NULL UNIQUE, password text NOT NULL, "emailVerifiedAt" text)`,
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
	describe(`a verified email on ${dialect}`, () => {
		const providerOf = async () =>
			drizzleProvider({
				db: (await stores[dialect]()) as DrizzleProviderOptions["db"],
				tables: {
					User: drizzleTableOf(User, { dialect, name: "users" }),
					Link: drizzleTableOf(Link, { dialect }),
				},
			});
		test("of several uses at once, one marks it (#667)", async () =>
			usedOnce(await providerOf()));
		test("a change keeps the address until the new one is verified, and holds when it is taken meanwhile (#667)", async () =>
			changes(await providerOf()));
	});
}
