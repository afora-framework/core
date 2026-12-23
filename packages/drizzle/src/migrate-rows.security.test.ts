import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	providerFrom,
	repositoryOf,
	wrapProvider,
} from "@afora/core";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { entityKind } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as drizzleProxy } from "drizzle-orm/pg-proxy";
import * as lite from "drizzle-orm/sqlite-core";
import { type DrizzleProviderOptions, drizzleProvider } from "./index";

/** The Postgres cases run when `AFORA_POSTGRES_URL` names a server, in a schema of their own. */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_rows_test_${process.pid}`;

class Wallet extends entityOf(
	blueprintOf((ctx) => ({
		balance: ctx.integer.with({ renamedFrom: "amount" }),
		owner: ctx.string,
		label: ctx.string,
	})),
	{
		name: "Wallet",
		schemaVersion: 2,
		upgrade: {
			// Reads another key than the one it gives.
			2: (data) => ({ ...data, label: `${data.owner}: ${data.amount}` }),
		},
	},
) {}

const ids = [1, 2, 3, 4, 5].map(
	(last) => `0190a1b2-c3d4-7e5f-8a9b-00000000000${last}`,
);
const [a, b, c, d, e] = ids as [string, string, string, string, string];
const createdAt = "2026-01-01T00:00:00.000Z";
const deletedAt = "2026-01-02T00:00:00.000Z";
const CREATE = `CREATE TABLE wallet (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, amount integer, balance integer, owner text, label text, schema_version integer)`;

const clients: SQL[] = [];
afterAll(async () => {
	const [admin] = clients;
	await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
	for (const client of clients) await client.close();
});

const STORES: Record<string, () => Promise<DrizzleProviderOptions>> = {
	async "bun:sqlite"() {
		const db = new Database(":memory:");
		db.run(CREATE);
		const { integer, text } = lite;
		const wallet = lite.sqliteTable("wallet", {
			id: text().primaryKey(),
			createdAt: text(),
			updatedAt: text(),
			deletedAt: text(),
			amount: integer(),
			balance: integer(),
			owner: text(),
			label: text(),
			schema_version: integer(),
		});
		return { db: drizzleSqlite(db), tables: { Wallet: wallet } };
	},
	async Postgres() {
		const client = new SQL(
			url as string,
			{ max: 4, connection: { search_path: schema } } as never,
		);
		clients.push(client);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await client.unsafe(CREATE);
		const { integer, text } = pg;
		const wallet = pg.pgTable("wallet", {
			id: text().primaryKey(),
			createdAt: text(),
			updatedAt: text(),
			deletedAt: text(),
			amount: integer(),
			balance: integer(),
			owner: text(),
			label: text(),
			schema_version: integer(),
		});
		return { db: drizzlePostgres({ client }), tables: { Wallet: wallet } };
	},
};

for (const [name, open] of Object.entries(STORES)) {
	describe.skipIf(name === "Postgres" && url === undefined)(
		`SEC-105: a rewrite keeps what was written after its page was read, on ${name}`,
		() => {
			it("reads the row again, brings it up and writes it", async () => {
				const provider = drizzleProvider(await open());
				const calls: string[] = [];
				let ran = false;
				/** What other calls write once the page was read. */
				const between = async (raw: RepositoryContext) => {
					const read = async (id: string) =>
						(await provider.findOne(raw, { where: { id } })) as RepositoryData;
					await provider.increment?.(raw, a, { amount: 50 });
					await provider.update(raw, { ...(await read(b)), owner: "bia" });
					await provider.update(raw, { ...(await read(c)), deletedAt });
					await provider.remove(raw, d);
				};
				const watched: IRepositoryProvider = wrapProvider(
					provider as IRepositoryProvider,
					{
						async around({ operation, context }, next) {
							calls.push(operation);
							const result = await next();
							if (operation === "findMany" && !ran) {
								ran = true;
								await between(context as RepositoryContext);
							}
							return result;
						},
					},
				);
				const Wallets = repositoryOf({ entity: Wallet, actions: ["findMany"] });
				const app = applicationOf({
					name: "bank",
					entities: { Wallet },
					repositories: { Wallets },
					provider: watched,
				});
				const raw = {
					entity: Wallet,
					name: "WalletRepository",
					unique: ["id"],
					indexes: {},
					env: {},
					schema: { key: "$v" },
				} as unknown as RepositoryContext;
				for (const id of ids)
					await provider.insert(raw, {
						id,
						createdAt,
						amount: 100,
						owner: "ana",
					});

				const report = await app.migrate({ mode: "apply" });
				expect(report.entities.Wallet).toMatchObject({
					scanned: 4,
					upgraded: 4,
					invalid: [],
				});
				const rows = await provider.findMany(raw, {
					withDeleted: true,
					orderBy: [{ key: "id", direction: "asc" }],
				});
				const row = { createdAt, owner: "ana", $v: 2 };
				expect(rows).toEqual([
					{ ...row, id: a, balance: 150, label: "ana: 150" },
					{ ...row, id: b, balance: 100, owner: "bia", label: "bia: 100" },
					{ ...row, id: c, balance: 100, deletedAt, label: "ana: 100" },
					{ ...row, id: e, balance: 100, label: "ana: 100" },
				]);

				// Rows in the current shape take no other query.
				calls.length = 0;
				await app.migrate({ mode: "apply" });
				expect(calls).toEqual(["findMany"]);
			});
		},
	);
}

/** The table of `Wallet` on SQLite. */
const liteWallet = lite.sqliteTable("wallet", {
	id: lite.text().primaryKey(),
	createdAt: lite.text(),
	updatedAt: lite.text(),
	deletedAt: lite.text(),
	amount: lite.integer(),
	balance: lite.integer(),
	owner: lite.text(),
	label: lite.text(),
	schema_version: lite.integer(),
});
const Wallets = repositoryOf({ entity: Wallet, actions: ["findMany"] });

describe.skipIf(url === undefined)(
	"SEC-105: a row held for its rewrite, on Postgres",
	() => {
		it("refuses a write of it, and lets rows that refer to it be inserted", async () => {
			const name = `${schema}_held`;
			const client = new SQL(
				url as string,
				{
					max: 3,
					connection: { search_path: name, lock_timeout: "300" },
				} as never,
			);
			try {
				await client.unsafe(`CREATE SCHEMA ${name}`);
				await client.unsafe(CREATE);
				await client.unsafe(
					"CREATE TABLE payment (wallet text REFERENCES wallet (id))",
				);
				await client.unsafe(
					`INSERT INTO wallet (id, "createdAt", amount, owner) VALUES ('${a}', '${createdAt}', 100, 'ana')`,
				);
				const outcomes: string[] = [];
				const outcomeOf = (query: string) =>
					client.unsafe(query).then(
						() => "done",
						() => "refused",
					);
				const { integer, text } = pg;
				const app = applicationOf({
					name: "bank",
					entities: { Wallet },
					repositories: { Wallets },
					provider: wrapProvider(
						drizzleProvider({
							db: drizzlePostgres({ client }),
							tables: {
								Wallet: pg.pgTable("wallet", {
									id: text().primaryKey(),
									createdAt: text(),
									updatedAt: text(),
									deletedAt: text(),
									amount: integer(),
									balance: integer(),
									owner: text(),
									label: text(),
									schema_version: integer(),
								}),
							},
						}) as IRepositoryProvider,
						{
							async around({ operation }, next) {
								const result = await next();
								if (operation === "findOne")
									outcomes.push(
										await outcomeOf(`INSERT INTO payment VALUES ('${a}')`),
										await outcomeOf("UPDATE wallet SET amount = 1"),
										await outcomeOf("DELETE FROM wallet"),
									);
								return result;
							},
						},
					),
				});
				await app.migrate({ mode: "apply" });
				expect(outcomes).toEqual(["done", "refused", "refused"]);
			} finally {
				await client.unsafe(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
				await client.close();
			}
		});
	},
);

describe("SEC-105: beside another connection that writes the SQLite file", () => {
	/** Two clients of one file: one for the provider, whose `findOne` the other follows with a write. */
	const open = () => {
		const directory = mkdtempSync(join(tmpdir(), "afora-rows-"));
		const file = join(directory, "wallet.db");
		const client = new Database(file);
		client.run("PRAGMA journal_mode = WAL");
		client.run(CREATE);
		client.run("CREATE TABLE other (n integer)");
		for (const id of ids)
			client.run(
				`INSERT INTO wallet (id, "createdAt", amount, owner) VALUES (?, ?, 100, 'ana')`,
				[id, createdAt],
			);
		const other = new Database(file);
		let refused = 0;
		const watched = (provider: IRepositoryProvider) =>
			wrapProvider(provider, {
				async around({ operation }, next) {
					const result = await next();
					if (operation === "findOne") {
						try {
							other.run("INSERT INTO other VALUES (1)");
						} catch {
							refused += 1;
						}
					}
					return result;
				},
			});
		return {
			client,
			watched,
			refused: () => refused,
			close() {
				client.close();
				other.close();
				rmSync(directory, { recursive: true, force: true });
			},
		};
	};
	const balances = (client: Database) =>
		client.query("SELECT balance FROM wallet").values().flat();

	for (const made of ["given", "made on start"])
		test(`every row is rewritten in one run, with a provider ${made}`, async () => {
			const { client, watched, refused, close } = open();
			const provider = () =>
				watched(
					drizzleProvider({
						db: drizzleSqlite(client),
						tables: { Wallet: liteWallet },
					}) as IRepositoryProvider,
				);
			const app = applicationOf({
				name: "bank",
				entities: { Wallet },
				repositories: { Wallets },
				provider: made === "given" ? provider() : providerFrom(provider),
			});
			await app.start();
			const report = await app.migrate({ mode: "apply" });
			expect(report.entities.Wallet?.upgraded).toBe(5);
			expect(balances(client)).toEqual([100, 100, 100, 100, 100]);
			// The transaction had its turn to write before it read.
			expect(refused()).toBe(5);
			await app.stop();
			close();
		});

	test("the transaction of a command holds nobody back until it writes", async () => {
		const { client, watched, refused, close } = open();
		const provider = watched(
			drizzleProvider({
				db: drizzleSqlite(client),
				tables: { Wallet: liteWallet },
			}) as IRepositoryProvider,
		);
		const context = {
			entity: Wallet,
			name: "WalletRepository",
			unique: ["id"],
		};
		await provider.transaction?.((tx) =>
			tx.findOne(context as unknown as RepositoryContext, { where: { id: a } }),
		);
		expect(refused()).toBe(0);
		close();
	});

	test("inside a transaction of the client it is a savepoint of it", async () => {
		const { client, close } = open();
		const options = {
			db: drizzleSqlite(client),
			tables: { Wallet: liteWallet },
		};
		const [one, two] = [drizzleProvider(options), drizzleProvider(options)];
		const app = applicationOf({
			name: "bank",
			entities: { Wallet },
			repositories: { Wallets },
			provider: two,
		});
		const undone = one.transaction?.(async () => {
			await app.migrate({ mode: "apply" });
			expect(balances(client)).toEqual([100, 100, 100, 100, 100]);
			throw new Error("refused");
		});
		await expect(undone).rejects.toThrow("refused");
		expect(balances(client)).toEqual([null, null, null, null, null]);
		close();
	});
});

for (const kind of ["PgRemoteSession", "PrismaPgSession"])
	test(`a driver that runs no transaction still rewrites the rows (${kind})`, async () => {
		const client = new PGlite();
		await client.exec(CREATE);
		const { integer, text } = pg;
		const db = drizzleProxy(async (query, params, method) => {
			const { rows } = await client.query(query, params, {
				rowMode: method === "all" ? "array" : "object",
			});
			return { rows };
		});
		// Prisma needs a client it generates: its session differs by this name.
		const { session } = db as unknown as { session: object };
		const Session = class extends (session.constructor as new () => object) {
			static readonly [entityKind] = kind;
		};
		Object.setPrototypeOf(session, Session.prototype);
		const provider = drizzleProvider({
			db,
			tables: {
				Wallet: pg.pgTable("wallet", {
					id: text().primaryKey(),
					createdAt: text(),
					updatedAt: text(),
					deletedAt: text(),
					amount: integer(),
					balance: integer(),
					owner: text(),
					label: text(),
					schema_version: integer(),
				}),
			},
		});
		await client.query(
			`INSERT INTO wallet (id, "createdAt", amount, owner) VALUES ($1, $2, 100, 'ana')`,
			[a, createdAt],
		);
		const app = applicationOf({
			name: "bank",
			entities: { Wallet },
			repositories: { Wallets },
			provider,
		});
		expect(provider.capabilities.locks).toBe(false);
		await app.migrate({ mode: "apply" });
		const { rows } = await client.query(
			"SELECT balance, label, schema_version FROM wallet",
		);
		expect(rows).toEqual([
			{ balance: 100, label: "ana: 100", schema_version: 2 },
		]);
		await client.close();
	});

describe("SEC-105: a column whose values cannot be compared", () => {
	class Cents {
		readonly #cents: number;
		constructor(cents: number) {
			this.#cents = cents;
		}
		get cents() {
			return this.#cents;
		}
	}
	const cents = lite.customType<{ data: Cents; driverData: number }>({
		dataType: () => "integer",
		toDriver: (value) => value.cents,
		fromDriver: (value) => new Cents(value),
	});

	it("keeps the value stored when the row is rewritten", async () => {
		const client = new Database(":memory:");
		client.run(
			`CREATE TABLE wallet (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, amount integer, balance integer, owner text, label text, extra integer, schema_version integer)`,
		);
		const insert = client.prepare(
			`INSERT INTO wallet (id, "createdAt", amount, owner, extra) VALUES (?, ?, 100, 'ana', 1)`,
		);
		insert.run(a, createdAt);
		insert.run(b, createdAt);
		const { integer, text } = lite;
		const provider = drizzleProvider({
			db: drizzleSqlite(client),
			tables: {
				Wallet: lite.sqliteTable("wallet", {
					id: text().primaryKey(),
					createdAt: text(),
					updatedAt: text(),
					deletedAt: text(),
					amount: integer(),
					balance: integer(),
					owner: text(),
					label: text(),
					extra: cents(),
					schema_version: integer(),
				}),
			},
		});
		const app = applicationOf({
			name: "bank",
			entities: { Wallet },
			repositories: {
				Wallets: repositoryOf({ entity: Wallet, actions: ["findMany"] }),
			},
			provider: wrapProvider(provider as IRepositoryProvider, {
				async around({ operation }, next) {
					const result = await next();
					if (operation === "findMany")
						client.run("UPDATE wallet SET extra = 2 WHERE id = ?", [a]);
					return result;
				},
			}),
		});
		await app.migrate({ mode: "apply" });
		expect(
			client.query("SELECT id, balance, extra FROM wallet ORDER BY id").all(),
		).toEqual([
			{ id: a, balance: 100, extra: 2 },
			{ id: b, balance: 100, extra: 1 },
		]);
	});
});
