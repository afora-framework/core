import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";
import { type DrizzleProviderOptions, drizzleProvider } from "./index";
import { distinctUniqueNameOf } from "./names";

// biome-ignore lint/suspicious/noExplicitAny: entities and tables of either dialect
type Any = any;
type Casing = "snake_case" | undefined;

const ANA = "01890a5d-ac96-774b-bcce-b302099a8057";

const client = new PGlite();
afterAll(() => client.close());
setDefaultTimeout(30_000);

interface Store {
	/** A new one each time, as Drizzle caches the casing of a table by its name. */
	readonly db: DrizzleProviderOptions["db"];
	run(statement: string): Promise<void>;
	rows(query: string): Promise<Record<string, unknown>[]>;
	columns(table: string): Promise<string[]>;
	/** The unique indexes, but those of primary keys, as `table: name (columns)`. */
	uniques(): Promise<string[]>;
}

const open = {
	async sqlite(casing?: Casing): Promise<Store> {
		const sqlite = new Database(":memory:");
		const rows = async (query: string) =>
			sqlite.query(query).all() as Record<string, unknown>[];
		return {
			get db() {
				return drizzleSqlite(sqlite, casing ? { casing } : {});
			},
			run: async (statement) => void sqlite.run(statement),
			rows,
			columns: async (table) =>
				(await rows(`PRAGMA table_info("${table}")`)).map((row) =>
					String(row.name),
				),
			uniques: async () =>
				(
					await rows(
						`SELECT m.tbl_name || ': ' || m.name || ' (' || (SELECT group_concat(COALESCE(i.name, '?'), ', ') FROM pragma_index_info(m.name) i) || ')' AS line FROM sqlite_master m WHERE m.type = 'index' AND m.sql LIKE 'CREATE UNIQUE%' ORDER BY 1`,
					)
				).map((row) => String(row.line)),
		};
	},
	async postgres(casing?: Casing): Promise<Store> {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		const rows = async (query: string) =>
			(await client.query<Record<string, unknown>>(query)).rows;
		return {
			get db() {
				return drizzlePglite(client, casing ? { casing } : {});
			},
			run: async (statement) => void (await client.exec(statement)),
			rows,
			columns: async (table) =>
				(
					await rows(
						`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`,
					)
				).map((row) => String(row.name)),
			uniques: async () =>
				(
					await rows(
						`SELECT t.relname || ': ' || i.relname || ' (' || (SELECT string_agg(a.attname, ', ') FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = ANY(x.indkey)) || ')' AS line FROM pg_index x JOIN pg_class t ON t.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid WHERE x.indisunique AND NOT x.indisprimary AND t.relnamespace = 'public'::regnamespace AND t.relname <> 'afora_migrations' ORDER BY 1`,
					)
				).map((row) => String(row.line)),
		};
	},
};

/** An entity named `name` with text keys. */
const entity = (
	name: string,
	keys: readonly string[],
	unique: readonly string[] = [],
	optional: readonly string[] = [],
): Any =>
	class extends entityOf(
		blueprintOf((ctx) =>
			Object.fromEntries(
				keys.map((key) => [
					key,
					optional.includes(key) ? ctx.optionalOf(ctx.string) : ctx.string,
				]),
			),
		) as Any,
		{ name, unique: unique as never },
	) {};

const lockOf = (entities: Record<string, Any>) =>
	schemaLockOf(applicationOf({ name: "columns", entities }).describe());

interface Run {
	readonly entities: Record<string, Any>;
	readonly tables: Record<string, Any>;
	readonly from?: Record<string, Any>;
	readonly destructive?: boolean;
	readonly migrations?: DrizzleProviderOptions["migrations"];
}

const appOf = (store: Store, { entities, tables, migrations }: Run): Any => {
	const provider = drizzleProvider({
		db: store.db,
		tables,
		migrations: migrations ?? "apply",
	} as DrizzleProviderOptions);
	return applicationOf({
		name: "columns",
		entities,
		repositories: Object.fromEntries(
			Object.entries(entities).map(([name, each]) => [
				`${name}s`,
				repositoryOf({
					entity: each,
					provider,
					actions: ["create", "findMany"],
				} as Any),
			]),
		),
	} as Any);
};

const migrate = (store: Store, run: Run): Promise<Any> =>
	appOf(store, run).migrate({
		mode: "apply",
		...(run.from ? { lock: lockOf(run.from) } : {}),
		...(run.destructive ? { destructive: true } : {}),
	});

const messageOf = (work: Promise<unknown>): Promise<string> =>
	work.then(
		() => "",
		(error: Error) => error.message,
	);

for (const dialect of ["sqlite", "postgres"] as const) {
	const text = (dialect === "sqlite" ? lite.text : pg.text) as Any;
	const make = (dialect === "sqlite" ? lite.sqliteTable : pg.pgTable) as Any;
	/** The Drizzle table `name`, with a text column for each key. */
	const table = (
		name: string,
		keys: readonly string[],
		others: Record<string, Any> = {},
	) =>
		make(name, {
			id: text().primaryKey(),
			...Object.fromEntries(
				[...keys, "createdAt", "updatedAt", "deletedAt"].map((key) => [
					key,
					text(),
				]),
			),
			...others,
		});
	const create = (store: Store, name: string, columns: readonly string[]) =>
		store.run(
			`CREATE TABLE "${name}" ("id" text PRIMARY KEY, ${columns.map((column) => `"${column}" text`).join(", ")})`,
		);

	for (const casing of [undefined, "snake_case"] as const) {
		const on = `on ${dialect}${casing ? ` with ${casing}` : ""}`;
		const sqlOf = (key: string) =>
			casing ? key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : key;
		const identity = ["createdAt", "updatedAt", "deletedAt"].map(sqlOf);
		const V1 = entity("User", ["fullName", "taxId"]);
		const created = async () => {
			const store = await open[dialect](casing);
			await create(store, "user", [
				...["fullName", "taxId"].map(sqlOf),
				...identity,
			]);
			await store.run(
				`INSERT INTO "user" ("id", "${sqlOf("fullName")}", "${sqlOf("taxId")}", "${sqlOf("createdAt")}") VALUES ('${ANA}', 'Ana', '10', '2026-01-01T00:00:00.000Z')`,
			);
			return store;
		};

		describe(`the columns migrate changes, ${on}`, () => {
			it("adds a key to the column queries use", async () => {
				const store = await created();
				const keys = ["fullName", "taxId", "nickName"];
				const run = {
					entities: { User: entity("User", keys, [], ["nickName"]) },
					tables: { User: table("user", keys) },
					from: { User: V1 },
				};
				await migrate(store, run);
				expect(await store.columns("user")).toEqual([
					"id",
					sqlOf("fullName"),
					sqlOf("taxId"),
					...identity,
					sqlOf("nickName"),
				]);
				const { Users } = appOf(store, run).repositories;
				await Users.create({ fullName: "Bia", taxId: "2", nickName: "B" });
				const found = await Users.findMany({});
				expect(found.map((each: Any) => each.nickName)).toEqual([
					undefined,
					"B",
				]);
			});

			it("makes a new unique key unique by its values", async () => {
				const store = await created();
				const keys = ["fullName", "taxId"];
				const run = {
					entities: { User: entity("User", keys, ["taxId"]) },
					tables: { User: table("user", keys) },
				};
				await migrate(store, { ...run, from: { User: V1 } });
				const column = sqlOf("taxId");
				expect(await store.uniques()).toEqual([
					`user: user_${column}_unique (${column})`,
				]);
				const { Users } = appOf(store, run).repositories;
				await Users.create({ fullName: "Bia", taxId: "20" });
				await expect(
					store.run(
						`INSERT INTO "user" ("id", "${column}") VALUES ('x', '20')`,
					),
				).rejects.toThrow();

				await migrate(store, {
					...run,
					entities: { User: V1 },
					from: run.entities,
				});
				expect(await store.uniques()).toEqual([]);
			});

			it("gives a new unique key (required or optional) its unique index in apply and file modes (#807)", async () => {
				const store = await created();
				const keys = ["fullName", "taxId", "code", "nick"];
				const columnCode = sqlOf("code");
				const columnNick = sqlOf("nick");
				const run = {
					entities: {
						User: entity("User", keys, ["code", "nick"], ["nick"]),
					},
					tables: { User: table("user", keys) },
					from: { User: V1 },
				};
				await migrate(store, run);
				const uniques = await store.uniques();
				expect(uniques).toContain(
					`user: user_${columnCode}_unique (${columnCode})`,
				);
				expect(uniques).toContain(
					`user: user_${columnNick}_unique (${columnNick})`,
				);
				await store.run(
					`INSERT INTO "user" ("id", "${columnCode}") VALUES ('x1', 'ABC')`,
				);
				await expect(
					store.run(
						`INSERT INTO "user" ("id", "${columnCode}") VALUES ('x2', 'ABC')`,
					),
				).rejects.toThrow();

				// File mode emits both ADD COLUMN and CREATE UNIQUE INDEX.
				const dir = await mkdtemp(join(tmpdir(), "afora-drizzle-807-"));
				try {
					const file = join(dir, "0001.sql");
					const fileStore = await created();
					const app = applicationOf({
						name: "app",
						entities: run.entities,
						repositories: {
							Users: repositoryOf({
								entity: run.entities.User,
								actions: ["findById"],
							}),
						},
						provider: drizzleProvider({
							db: fileStore.db,
							tables: run.tables,
							migrations: { file },
						}),
					});
					await app.migrate({ mode: "apply", lock: lockOf(run.from) });
					const sqlText = await readFile(file, "utf8");
					expect(sqlText).toContain(`ADD COLUMN "${columnCode}"`);
					expect(sqlText).toContain(
						`CREATE UNIQUE INDEX IF NOT EXISTS "user_${columnCode}_unique" ON "user" ("${columnCode}");`,
					);
					expect(sqlText).toContain(`ADD COLUMN "${columnNick}"`);
					expect(sqlText).toContain(
						`CREATE UNIQUE INDEX IF NOT EXISTS "user_${columnNick}_unique" ON "user" ("${columnNick}");`,
					);
				} finally {
					await rm(dir, { recursive: true, force: true });
				}

				// Taken index name collision uses distinctUniqueNameOf.
				const collisionStore = await created();
				await collisionStore.run(
					`CREATE TABLE "other_807" ("id" text PRIMARY KEY, "${columnCode}" text)`,
				);
				await collisionStore.run(
					`CREATE UNIQUE INDEX "user_${columnCode}_unique" ON "other_807" ("${columnCode}")`,
				);
				await migrate(collisionStore, {
					entities: { User: entity("User", ["fullName", "taxId", "code"], ["code"]) },
					tables: { User: table("user", ["fullName", "taxId", "code"]) },
					from: { User: V1 },
				});
				const expectedName = distinctUniqueNameOf("user", [columnCode]);
				expect(await collisionStore.uniques()).toContain(
					`user: ${expectedName} (${columnCode})`,
				);
			});

			it("renames a key and keeps its values", async () => {
				const store = await created();
				class User extends entityOf(
					blueprintOf((ctx) => ({
						legalName: ctx.string.with({ renamedFrom: "fullName" } as Any),
						taxId: ctx.string,
					})),
					{ name: "User" },
				) {}
				await migrate(store, {
					entities: { User },
					tables: { User: table("user", ["legalName", "taxId"]) },
					from: { User: V1 },
				});
				expect(await store.columns("user")).not.toContain(sqlOf("fullName"));
				expect(
					await store.rows(
						`SELECT "${sqlOf("legalName")}" AS name FROM "user"`,
					),
				).toEqual([{ name: "Ana" }]);
			});

			it("drops the column named as a removed key, only when destructive", async () => {
				const store = await created();
				await store.run(`ALTER TABLE "user" ADD COLUMN "note" text`);
				const run = {
					entities: { User: V1 },
					tables: { User: table("user", ["fullName", "taxId"]) },
					from: { User: entity("User", ["fullName", "taxId", "note"]) },
				};
				await migrate(store, run);
				expect(await store.columns("user")).toContain("note");
				await migrate(store, { ...run, destructive: true });
				expect(await store.columns("user")).not.toContain("note");
			});

			it("keeps a column another key uses, and its values", async () => {
				const store = await created();
				await store.run(`ALTER TABLE "user" ADD COLUMN "note" text`);
				await store.run(`UPDATE "user" SET "note" = 'kept'`);
				const base = ["fullName", "taxId"];
				const from = { User: entity("User", [...base, "note"]) };
				const tables = {
					User: table("user", base, { comment: text("note") }),
				};
				// Removed and added, and then as a rename that has nothing to take.
				await migrate(store, {
					entities: { User: entity("User", [...base, "comment"]) },
					tables,
					from,
					destructive: true,
				});
				class Other extends entityOf(
					blueprintOf((ctx) => ({
						fullName: ctx.string,
						taxId: ctx.string,
						comment: ctx.string,
						other: ctx.string.with({ renamedFrom: "note" } as Any),
					})),
					{ name: "User" },
				) {}
				expect(
					await messageOf(
						migrate(store, {
							entities: { User: Other },
							tables: {
								User: table("user", [...base, "other"], {
									comment: text("note"),
								}),
							},
							from,
						}),
					),
				).toContain('no column "note"');
				expect(await store.rows(`SELECT "note" FROM "user"`)).toEqual([
					{ note: "kept" },
				]);
			});

			it("names the key of a unique violation the database finds", async () => {
				const store = await created();
				const column = sqlOf("taxId");
				await store.run(`CREATE UNIQUE INDEX "one" ON "user" ("${column}")`);
				const provider = drizzleProvider({
					db: store.db,
					tables: { User: table("user", ["fullName", "taxId"]) },
				});
				const error = await provider
					.insert({ entity: V1, name: "Users", unique: [], env: {} } as Any, {
						id: "2",
						fullName: "Bia",
						taxId: "10",
					})
					.then(
						() => undefined,
						(thrown: Any) => thrown,
					);
				expect(error?.name).toBe("RepositoryUniqueViolation");
				expect(error?.details).toEqual({ key: "taxId" });
			});

			it("replaces an expired row with the one an increment creates", async () => {
				const store = await open[dialect](casing);
				await store.run(
					`CREATE TABLE "quota" ("id" text PRIMARY KEY, "usedCount" integer, "used_count" integer, "${sqlOf("expiresAt")}" text)`,
				);
				const provider = drizzleProvider({
					db: store.db,
					tables: {
						Quota: make("quota", {
							id: text().primaryKey(),
							usedCount: (dialect === "sqlite" ? lite : pg).integer(),
							expiresAt: text(),
						}),
					},
				});
				const context = {
					entity: entity("Quota", []),
					name: "Quotas",
					unique: ["id"],
					env: {},
					expiry: { key: "expiresAt" },
				} as Any;
				const add = (day: number) =>
					provider.increment?.(context, "a", { usedCount: 1 }, {
						create: { usedCount: 1, expiresAt: `2026-01-0${day + 1}` },
						now: `2026-01-0${day}`,
					} as Any) as Promise<Any>;
				expect((await add(1)).usedCount).toBe(1);
				expect((await add(1)).usedCount).toBe(2);
				expect(await add(3)).toEqual({
					id: "a",
					usedCount: 1,
					expiresAt: "2026-01-04",
				});
			});

			it("refuses a table that lacks a column no change adds, to migrate and to read", async () => {
				const store = await created();
				const before = await store.columns("user");
				const keys = ["fullName", "taxId", "nickName"];
				const run = {
					entities: { User: entity("User", keys, [], ["nickName"]) },
					tables: { User: table("user", keys) },
				};
				const missing = `"${sqlOf("nickName")}"`;
				for (const from of [undefined, run.entities]) {
					const message = await messageOf(
						migrate(store, { ...run, ...(from ? { from } : {}) }),
					);
					expect(message).toContain(`has no column ${missing}`);
				}
				expect(await store.columns("user")).toEqual(before);
				for (const read of [
					appOf(store, run).repositories.Users.findMany({}),
					appOf(store, run).migrate({
						mode: "check",
						lock: lockOf({ User: V1 }),
					}),
				]) {
					const message = await messageOf(read);
					expect(message).toContain(sqlOf("nickName"));
					expect(message).toContain("The table lacks a column");
				}
				// With the lock of the shape it has, it is added.
				await migrate(store, { ...run, from: { User: V1 } });
				expect(
					await appOf(store, run).repositories.Users.findMany({}),
				).toHaveLength(1);
			});
		});

		it(`fills an added column with its default as the column stores it, ${on}`, async () => {
			const store = await created();
			const date = new Date(1_000_000_000_000);
			const added: Record<string, Any> = {
				homeRegion: text().notNull().default(sql`'eu'`),
				zone: text().default(sql`${"it's"}`),
				since:
					dialect === "sqlite"
						? lite.integer({ mode: "timestamp" }).default(date)
						: pg.timestamp({ withTimezone: true }).default(date),
				active:
					dialect === "sqlite"
						? lite.integer({ mode: "boolean" }).notNull().default(true)
						: pg.boolean().notNull().default(true),
				settings: (dialect === "sqlite"
					? lite.text({ mode: "json" })
					: pg.jsonb()
				).default({ said: "it's" }),
				word: (dialect === "sqlite"
					? lite.text({ mode: "json" })
					: pg.jsonb()
				).default("it's"),
				quoted: text().default(`it's "so"`),
				bytes: (dialect === "sqlite"
					? lite.blob({ mode: "buffer" })
					: pg.customType<{ data: Uint8Array }>({
							dataType: () => "bytea",
						})()
				).default(Buffer.from([1, 255]) as never),
			};
			const provider = drizzleProvider({
				db: store.db,
				tables: { User: table("user", ["fullName", "taxId"], added) },
				migrations: "apply",
			});
			const context = {
				entity: V1,
				name: "Users",
				unique: ["id"],
				env: {},
			} as Any;
			await provider.migrate?.(context, {
				entity: "User",
				destructive: false,
				changes: Object.keys(added).map((key) => ({
					entity: "User",
					class: "automatic",
					satisfied: true,
					destructive: false,
					change: "added-optional",
					key,
				})),
			});
			const row = await provider.findOne(context, { where: { id: ANA } });
			const bytes = [...((row?.bytes ?? []) as Uint8Array)];
			expect<Any>({ ...row, bytes }).toEqual({
				id: ANA,
				fullName: "Ana",
				taxId: "10",
				createdAt: "2026-01-01T00:00:00.000Z",
				homeRegion: "eu",
				zone: "it's",
				since: date.toISOString(),
				active: true,
				settings: { said: "it's" },
				word: "it's",
				quoted: `it's "so"`,
				bytes: [1, 255],
			});
		});
	}

	describe(`unique indexes that would share a name, on ${dialect}`, () => {
		const identity = ["createdAt", "updatedAt", "deletedAt"];
		// Both keys give the name "user_account_email_unique".
		const User = entity("User", ["account_email"], ["account_email"]);
		const Plain = entity("UserAccount", ["email"]);
		const UserAccount = entity("UserAccount", ["email"], ["email"]);
		const tables = {
			User: table("user", ["account_email"]),
			UserAccount: table("user_account", ["email"]),
		};
		const before = {
			User: entity("User", ["account_email"]),
			UserAccount: Plain,
		};
		const first = "user: user_account_email_unique (account_email)";
		const second = `user_account: ${distinctUniqueNameOf("user_account", ["email"])} (email)`;
		const stored = async () => {
			const store = await open[dialect]();
			await create(store, "user", ["account_email", ...identity]);
			await create(store, "user_account", ["email", ...identity]);
			return store;
		};

		it("gives the second one a name of its own, and drops that alone", async () => {
			const store = await stored();
			const wide = { User, UserAccount };
			await migrate(store, { entities: wide, tables, from: before });
			expect(await store.uniques()).toEqual([first, second]);
			const narrow = { User, UserAccount: Plain };
			await migrate(store, { entities: narrow, tables, from: wide });
			expect(await store.uniques()).toEqual([first]);
			// Without one of its own, that of the other table stays.
			await store.run(`DROP TABLE afora_migrations`);
			await migrate(store, { entities: narrow, tables, from: wide });
			expect(await store.uniques()).toEqual([first]);
		});

		it("tells them apart in one file", async () => {
			const store = await stored();
			const folder = await mkdtemp(join(tmpdir(), "afora-columns-"));
			const file = join(folder, "0001.sql");
			try {
				await migrate(store, {
					entities: { User, UserAccount },
					tables,
					from: before,
					migrations: { file },
				});
				for (const statement of (await readFile(file, "utf8")).split(
					"--> statement-breakpoint",
				))
					await store.run(statement);
			} finally {
				await rm(folder, { recursive: true });
			}
			expect(await store.uniques()).toEqual([first, second]);
		});

		it("keeps an index already made under the usual name", async () => {
			const store = await stored();
			// Of the developer: it leaves the deleted rows out.
			await store.run(
				`CREATE UNIQUE INDEX "user_account_email_unique" ON "user" ("account_email") WHERE "deletedAt" IS NULL`,
			);
			await migrate(store, {
				entities: { User, UserAccount: Plain },
				tables,
				from: before,
			});
			expect(await store.uniques()).toEqual([first]);
		});

		it("refuses when both names are taken", async () => {
			const store = await stored();
			for (const name of [
				"user_account_email_unique",
				distinctUniqueNameOf("user_account", ["email"]),
			])
				await store.run(`CREATE INDEX "${name}" ON "user" ("createdAt")`);
			expect(
				await messageOf(
					migrate(store, {
						entities: { UserAccount },
						tables,
						from: { UserAccount: Plain },
					}),
				),
			).toContain('another one has "user_account_email_unique"');
			expect(await store.uniques()).toEqual([]);
		});
	});

	it(`migrates two entities over one table, the one that adds a column first, on ${dialect}`, async () => {
		const store = await open[dialect]();
		await create(store, "pet", ["name", "createdAt", "updatedAt", "deletedAt"]);
		const shared = table("pet", ["name", "bark"]);
		const Cat = entity("Cat", ["name"]);
		const run = {
			entities: { Cat, Dog: entity("Dog", ["name", "bark"], [], ["bark"]) },
			tables: { Cat: shared, Dog: shared },
		};
		const lock = lockOf({ Cat, Dog: entity("Dog", ["name"]) });
		const app = appOf(store, run);
		expect(await messageOf(app.migrate({ mode: "apply", lock }))).toContain(
			"entities: [",
		);
		await app.migrate({ mode: "apply", lock, entities: ["Dog"] });
		await app.migrate({ mode: "apply", lock });
		expect(await store.columns("pet")).toContain("bark");
	});

	it(`counts the generated columns a table has, on ${dialect}`, async () => {
		const store = await open[dialect]();
		await store.run(
			`CREATE TABLE "note" ("id" text PRIMARY KEY, "body" text, "createdAt" text, "updatedAt" text, "deletedAt" text, "loud" text GENERATED ALWAYS AS (upper("body")) ${dialect === "sqlite" ? "VIRTUAL" : "STORED"})`,
		);
		await migrate(store, {
			entities: { Note: entity("Note", ["body"]) },
			tables: {
				Note: table("note", ["body"], {
					loud: text().generatedAlwaysAs(sql`upper("body")`),
				}),
			},
		});
		expect(await store.columns("note")).toContain("body");
	});
}

describe("the 63 bytes Postgres keeps of a name", () => {
	it("indexes two keys whose names differ after them, and finds a longer column", async () => {
		const one = "externalReferenceIdentifierOfTheInvoice";
		const two = "externalReferenceIdentifierOfTheContract";
		const long = `note${"n".repeat(70)}`;
		const name = "customer_subscription_agreement";
		const keys = [one, two, long];
		const store = await open.postgres();
		await store.run(
			`CREATE TABLE ${name} ("id" text PRIMARY KEY, ${[...keys, "createdAt", "updatedAt", "deletedAt"].map((key) => `"${key}" text`).join(", ")})`,
		);
		const columns = Object.fromEntries(
			["id", ...keys, "createdAt", "updatedAt", "deletedAt"].map((key) => [
				key,
				pg.text(),
			]),
		);
		await migrate(store, {
			entities: { Agreement: entity("Agreement", keys, [one, two]) },
			tables: { Agreement: pg.pgTable(name, columns) },
			from: { Agreement: entity("Agreement", keys) },
		});
		expect(await store.uniques()).toHaveLength(2);
	});
});

describe("SQLite", () => {
	it("reads a numeric bigint without losing digits", async () => {
		const store = await open.sqlite();
		await store.run(`CREATE TABLE "account" ("id" text, "total" numeric)`);
		await store.run(`INSERT INTO "account" VALUES ('a', 9007199254740993)`);
		const provider = drizzleProvider({
			db: store.db,
			tables: {
				Account: lite.sqliteTable("account", {
					id: lite.text().primaryKey(),
					total: lite.numeric({ mode: "bigint" }),
				}),
			},
		});
		const context = {
			entity: entity("Account", []),
			name: "Accounts",
			unique: ["id"],
			env: {},
		} as Any;
		expect(await provider.findOne(context)).toEqual({
			id: "a",
			total: 9007199254740993n,
		});
	});

	it("migrates through a driver that gives rows as arrays, each plan once", async () => {
		const sqlite = new Database(":memory:");
		const all = (query: string) => sqlite.query(query).all() as Any[];
		for (const [name, column] of [
			["user", "account_email"],
			["user_account", "email"],
		])
			sqlite.run(
				`CREATE TABLE "${name}" ("id" text PRIMARY KEY, "${column}" text, "old" text, "createdAt" text, "updatedAt" text, "deletedAt" text)`,
			);
		sqlite.run(
			`CREATE UNIQUE INDEX "user_account_email_unique" ON "user" ("account_email")`,
		);
		const store = {
			get db() {
				return drizzleProxy(async (query, params, method) => {
					const statement = sqlite.prepare(query);
					if (method === "run") {
						statement.run(...(params as Any));
						return { rows: [] };
					}
					const rows = statement.values(...(params as Any));
					return { rows: method === "get" ? (rows[0] as Any) : rows };
				});
			},
		} as Any;
		const V1 = entity("UserAccount", ["email", "old"]);
		const V2 = entity("UserAccount", ["email", "note"], ["email"], ["note"]);
		const run = {
			entities: { UserAccount: V2 },
			tables: {
				UserAccount: lite.sqliteTable(
					"user_account",
					Object.fromEntries(
						["id", "email", "note", "createdAt", "updatedAt", "deletedAt"].map(
							(key) => [key, lite.text()],
						),
					),
				),
			},
			from: { UserAccount: V1 },
			destructive: true,
		};
		expect((await migrate(store, run)).entities.UserAccount).toMatchObject({
			alreadyApplied: false,
		});
		expect(
			all(`PRAGMA table_info("user_account")`).map((each) => each.name),
		).toEqual(["id", "email", "createdAt", "updatedAt", "deletedAt", "note"]);
		const own = distinctUniqueNameOf("user_account", ["email"]);
		expect(
			all(`PRAGMA index_list("user_account")`).map((each) => each.name),
		).toContain(own);
		expect((await migrate(store, run)).entities.UserAccount).toMatchObject({
			alreadyApplied: true,
		});
	});
});
