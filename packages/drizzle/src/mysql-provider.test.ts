import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	blueprintOf,
	type EventDefinition,
	entityOf,
	eventOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
	repositoryOf,
	Serial,
	TenantMismatch,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { providerContract } from "@afora/core/testing";
import {
	boolean,
	int,
	json,
	MySqlDialect,
	mysqlTable,
	varchar,
} from "drizzle-orm/mysql-core";
import { drizzle as proxy } from "drizzle-orm/mysql-proxy";
import { drizzle } from "drizzle-orm/mysql2";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createConnection, createPool, type Pool } from "mysql2/promise";
import { recorded } from "../../../tests/support/record";
import { onlyCases, TEXT_CASES } from "../tests/kit-search";
import {
	lockWait,
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { mysqlDialect } from "./dialect/mysql";
import {
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";
import { serverOf } from "./mysql-session";
import { sequencesDdlOf } from "./sequences";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* The provider over MySQL and MariaDB (#681). */

/** Tables for the contract kit: its entity has more keys than its blueprint. */
const accountTable = (name: string) =>
	mysqlTable(name, {
		id: varchar("id", { length: 255 }).primaryKey(),
		email: varchar("email", { length: 255 }).unique(),
		name: varchar("name", { length: 255 }),
		nameFolded: varchar("name_folded", { length: 768 }),
		age: int("age"),
		active: boolean("active"),
		address: json("address"),
		tags: json("tags"),
		group: int("group"),
		n: int("n"),
		visits: int("visits"),
		version: int("version"),
		deletedAt: varchar("deletedAt", { length: 30 }),
		expiresAt: varchar("expiresAt", { length: 30 }),
		schemaVersion: int("schema_version"),
	});

const accountDdl = (name: string) =>
	`CREATE TABLE \`${name}\` (id varchar(255) PRIMARY KEY, email varchar(255), name varchar(255), name_folded varchar(768), age int, active boolean, address json, tags json, \`group\` int, n int, visits int, version int, deletedAt varchar(30), expiresAt varchar(30), schema_version int, UNIQUE KEY \`${name}_email_unique\` (email)) COLLATE utf8mb4_0900_bin`;

const contractTables = () => ({
	Accounts: accountTable("accounts"),
	One: accountTable("one"),
	Two: accountTable("two"),
	Serials: mysqlTable("serials", {
		id: int("id").primaryKey().autoincrement(),
		email: varchar("email", { length: 255 }).unique("serials_email_unique"),
		name: varchar("name", { length: 255 }),
	}),
	ScopedAccounts: scopedTable(),
	LocalizedAccounts: mysqlTable("localized_accounts", {
		id: varchar("id", { length: 255 }).primaryKey(),
		group: int("group"),
		title: json("title"),
		rank: json("rank"),
	}),
	NumberedAccounts: mysqlTable("numbered_accounts", {
		id: varchar("id", { length: 255 }).primaryKey(),
		tenantId: varchar("tenantId", { length: 255 }),
		parentId: varchar("parentId", { length: 255 }),
		name: varchar("name", { length: 255 }),
		number: int("number"),
		deletedAt: varchar("deletedAt", { length: 30 }),
	}),
	afora_sequences: drizzleSequencesTable("mysql"),
});

const scopedTable = () =>
	mysqlTable("scoped_accounts", {
		id: varchar("id", { length: 255 }).primaryKey(),
		tenantId: varchar("tenantId", { length: 255 }),
		email: varchar("email", { length: 255 }),
		name: varchar("name", { length: 255 }),
		visits: int("visits"),
		version: int("version"),
		deletedAt: varchar("deletedAt", { length: 30 }),
		expiresAt: varchar("expiresAt", { length: 30 }),
	});

const CONTRACT_DDL = [
	accountDdl("accounts"),
	accountDdl("one"),
	accountDdl("two"),
	"CREATE TABLE serials (id int PRIMARY KEY AUTO_INCREMENT, email varchar(255), name varchar(255), UNIQUE KEY serials_email_unique (email)) COLLATE utf8mb4_0900_bin",
	"CREATE TABLE numbered_accounts (id varchar(255) PRIMARY KEY, tenantId varchar(255), parentId varchar(255), name varchar(255), number int, deletedAt varchar(30)) COLLATE utf8mb4_0900_bin",
	sequencesDdlOf(mysqlDialect),
	"CREATE TABLE localized_accounts (id varchar(255) PRIMARY KEY, `group` int, title json, `rank` json) COLLATE utf8mb4_0900_bin",
	"CREATE TABLE scoped_accounts (id varchar(255) PRIMARY KEY, tenantId varchar(255), email varchar(255), name varchar(255), visits int, version int, deletedAt varchar(30), expiresAt varchar(30), UNIQUE KEY scoped_accounts_tenantId_email_unique (tenantId, email)) COLLATE utf8mb4_0900_bin",
];

const ddlOf = (table: object) =>
	createStatementsOf([table], new MySqlDialect() as never);

const reasonOf = async (work: () => unknown): Promise<string> => {
	try {
		await work();
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
		return (error as { details: { reason: string } }).details.reason;
	}
	throw new Error("nothing was thrown");
};

const accountContext = (): RepositoryContext => {
	class Account extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
	) {}
	return {
		entity: Account,
		name: "Accounts",
		unique: ["id", "email"],
		env: {},
	} as unknown as RepositoryContext;
};

test("the session checks refuse an old server (#681)", async () => {
	const good = {
		mode: "STRICT_TRANS_TABLES",
		charset: "utf8mb4",
		autocommit: 1,
		version: "8.0.21",
	};
	expect(serverOf(good)).toEqual({ mariadb: false });
	// MariaDB alone cuts what it sorts at `max_sort_length`.
	expect(serverOf({ ...good, sortLength: 64 })).toEqual({ mariadb: false });
	expect(
		await reasonOf(() =>
			serverOf({ ...good, version: "11.8.0-MariaDB", sortLength: 1023 }),
		),
	).toContain("max_sort_length");
	expect(serverOf({ ...good, version: "11.4.5-MariaDB" })).toEqual({
		mariadb: true,
	});
	for (const version of ["8.0.20", "5.7.44", "11.4.4-MariaDB"])
		expect(await reasonOf(() => serverOf({ ...good, version }))).toContain(
			"at least",
		);
});

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`the provider on ${server}`, () => {
		let scratch: ScratchDatabase;
		let address: string;

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "provider");
			for (const statement of CONTRACT_DDL) await scratch.pool.query(statement);
			const [rows] = await scratch.pool.query("select database() as name");
			const target = new URL(url as string);
			target.pathname = (rows as { name: string }[])[0]?.name as string;
			address = target.href;
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		const empty = async () => {
			for (const table of [
				"accounts",
				"one",
				"two",
				"serials",
				"scoped_accounts",
				"numbered_accounts",
				"localized_accounts",
				"afora_sequences",
			])
				await scratch.pool.query(`delete from \`${table}\``);
		};

		/** A provider over a pool of one connection set by `statement`. */
		const sessionOf = (statement: string) => {
			const pool = createPool({ uri: address, connectionLimit: 1 });
			pool.on("connection", (connection) => {
				connection.query(statement);
			});
			const provider = drizzleProvider({
				db: drizzle(pool),
				tables: contractTables(),
			});
			return { pool, provider };
		};

		const provider = (pool: Pool = scratch.pool) =>
			drizzleProvider({ db: drizzle(pool), tables: contractTables() });

		/**
		 * Runs `write` while another connection holds what `statements` did and
		 * has not committed, then commits them; gives what `write` threw.
		 */
		const meanwhile = async (
			statements: readonly string[],
			write: () => Promise<unknown>,
		): Promise<unknown> => {
			const other = await scratch.pool.getConnection();
			try {
				await other.beginTransaction();
				for (const statement of statements) await other.query(statement);
				const outcome = write().then(
					() => undefined,
					(error: unknown) => error,
				);
				await lockWait(scratch.pool);
				await other.commit();
				return await outcome;
			} finally {
				await other.rollback();
				other.release();
			}
		};

		const storedOf = async (table: string) => {
			const [rows] = await scratch.pool.query(
				`select * from \`${table}\` order by id`,
			);
			return rows as Record<string, unknown>[];
		};

		const account = (id: string, more: Record<string, unknown> = {}) => ({
			id,
			email: `${id}@example.com`,
			name: id,
			...more,
		});

		it("a stale version conflicts when two write at once (#681)", async () => {
			await empty();
			const context = accountContext();
			const accounts = provider();
			await accounts.insert(context, account("1", { version: 1 }));
			const write = (name: string) =>
				accounts.update(context, account("1", { name, version: 2 }), {
					expectedVersion: 1,
				});
			const error = await meanwhile(
				["update accounts set version = 2, name = 'other' where id = '1'"],
				() => write("mine"),
			);
			expect(error).toBeInstanceOf(RepositoryConcurrencyConflict);
			expect((error as { details: object }).details).toEqual({
				id: "1",
				expected: 1,
				actual: 2,
			});
			expect((await storedOf("accounts"))[0]?.name).toBe("other");

			for (let round = 0; round < 10; round++) {
				await scratch.pool.query("update accounts set version = 1");
				const outcomes = await Promise.allSettled([write("a"), write("b")]);
				expect(outcomes.map(({ status }) => status).sort()).toEqual([
					"fulfilled",
					"rejected",
				]);
			}
			// A removal waits for the row as well.
			expect(
				await meanwhile(
					["update accounts set version = 3 where id = '1'"],
					() => accounts.remove(context, "1", { expectedVersion: 2 }),
				),
			).toBeInstanceOf(RepositoryConcurrencyConflict);
			expect(await storedOf("accounts")).toHaveLength(1);
		});

		it("another tenant's row is never written (#681)", async () => {
			await empty();
			class ScopedAccount extends entityOf(
				blueprintOf((ctx) => ({
					tenantId: ctx.string,
					email: ctx.string,
					name: ctx.string,
				})),
				{ name: "ScopedAccounts" },
			) {}
			const context = {
				entity: ScopedAccount,
				name: "ScopedAccounts",
				unique: ["id", "email"],
				scope: { key: "tenantId", value: "a" },
				env: {},
			} as unknown as RepositoryContext;
			const accounts = provider();
			const data = account("1", { tenantId: "a" });
			await accounts.insert(context, data);
			const move = "update scoped_accounts set tenantId = 'b'";
			for (const write of [
				() => accounts.update(context, { ...data, name: "mine" }),
				() => accounts.remove(context, "1"),
			]) {
				await scratch.pool.query("update scoped_accounts set tenantId = 'a'");
				expect(await meanwhile([move], write)).toBeInstanceOf(TenantMismatch);
				const rows = await storedOf("scoped_accounts");
				expect(rows.map((row) => [row.tenantId, row.name])).toEqual([
					["b", "1"],
				]);
			}
		});

		it("an unchanged update succeeds (#681)", async () => {
			await empty();
			const context = accountContext();
			// Without the flag, MySQL counts the rows changed, not those found.
			for (const flags of [["FOUND_ROWS"], ["-FOUND_ROWS"]]) {
				const pool = createPool({ uri: address, flags });
				const accounts = provider(pool);
				const data = account(flags[0] as string);
				await accounts.insert(context, data);
				await accounts.update(context, data);
				await accounts.update(context, data);
				expect(
					await accounts.findOne(context, { where: { id: data.id } }),
				).toEqual(data);
				await accounts.remove(context, data.id);
				await expect(accounts.update(context, data)).rejects.toBeInstanceOf(
					RepositoryEntityNotFound,
				);
				await expect(accounts.remove(context, data.id)).rejects.toBeInstanceOf(
					RepositoryEntityNotFound,
				);
				await pool.end();
			}
		});

		it("a unique key taken meanwhile is named (#681)", async () => {
			await empty();
			const context = accountContext();
			const accounts = provider();
			await accounts.insert(context, account("1"));
			// A value that reads as the end of the message names nothing.
			const taken = "x' for key 'PRIMARY";
			const take = (id: string) =>
				`insert into accounts (id, email) values ('${id}', 'x'' for key ''PRIMARY')`;
			const writes = [
				[
					"email",
					() => accounts.update(context, account("1", { email: taken })),
				],
				[
					"email",
					() => accounts.insert(context, account("3", { email: taken })),
				],
				["id", () => accounts.insert(context, account("2"))],
			] as const;
			for (const [key, write] of writes) {
				await scratch.pool.query("delete from accounts where id <> '1'");
				const error = await meanwhile([take("2")], write);
				expect(error).toBeInstanceOf(RepositoryUniqueViolation);
				expect((error as { details: unknown }).details).toEqual({ key });
			}
			expect((await storedOf("accounts"))[0]?.email).toBe("1@example.com");
		});

		it("restore gives onRestore once, and a stale version nothing (#681)", async () => {
			class Memo extends entityOf(
				blueprintOf((ctx) => ({ text: ctx.string })),
				{ name: "Memo", versioned: true, onRestore: () => Restored },
			) {}
			const Restored: EventDefinition = eventOf("restored", Memo);
			const table = drizzleTableOf(Memo, { dialect: "mysql" });
			for (const statement of ddlOf(table)) await scratch.pool.query(statement);
			const Memos = repositoryOf({
				entity: Memo,
				provider: drizzleProvider({
					db: drizzle(scratch.pool),
					tables: { Memo: table },
				}),
				actions: ["create", "findById", "delete", "restore"],
				deletion: "soft",
			});
			const { id } = await Memos.create({ text: "a" });
			await Memos.delete(id);
			await expect(Memos.restore(id, { version: 99 })).rejects.toBeInstanceOf(
				RepositoryConcurrencyConflict,
			);
			const restored = await Memos.restore(id);
			expect(restored.pullEvents().map(({ name }) => name)).toEqual([
				"restored",
			]);
			const read = await Memos.findById(id);
			expect(read?.toJSON()).toEqual(restored.toJSON());
			expect((await Memos.restore(id)).pullEvents()).toEqual([]);
		});

		it("writes in the transaction of the caller, which reads what is committed (#681)", async () => {
			await empty();
			const context = accountContext();
			const accounts = provider();
			const data = account("1");
			await accounts.insert(context, data);
			const undone = new Error("undone");
			const work = accounts.transaction?.(async (inside) => {
				expect(await inside.count(context)).toBe(1);
				await scratch.pool.query("insert into accounts (id) values ('2')");
				expect(await inside.count(context)).toBe(2);
				await Promise.all([
					inside.update(context, { ...data, name: "mine" }),
					inside.remove(context, "2"),
				]);
				expect(await inside.findMany(context)).toEqual([
					{ ...data, name: "mine" },
				]);
				throw undone;
			});
			await expect(work).rejects.toBe(undone);
			expect((await storedOf("accounts")).map((row) => row.name)).toEqual([
				"1",
				null,
			]);
		});

		providerContract(
			recorded(server.toLowerCase(), { describe, expect, it }),
			async () => {
				await empty();
				await scratch.pool.query("drop table if exists afora_migrations");
				return drizzleProvider({
					db: drizzle(scratch.pool),
					tables: contractTables(),
					// The journal and the cases of encrypted keys go through `app.migrate`.
					migrations: "apply",
				});
			},
			// Takes the declared index and leaves the plan to the server.
			{ indexes: true },
		);

		onlyCases(
			TEXT_CASES,
			recorded(server.toLowerCase(), { describe, expect, it }),
			async () => {
				await empty();
				return drizzleProvider({
					db: drizzle(scratch.pool),
					tables: contractTables(),
					text: { Accounts: ["name"] },
				});
			},
		);

		it("refuses a single connection, a loose sql_mode, NO_BACKSLASH_ESCAPES (#681)", async () => {
			const tables = contractTables();
			const connection = await createConnection(address);
			expect(
				await reasonOf(() =>
					drizzleProvider({ db: drizzle(connection), tables }),
				),
			).toContain("pool");
			await connection.end();
			const db = drizzle(scratch.pool);
			await db.transaction(async (tx) => {
				expect(
					await reasonOf(() => drizzleProvider({ db: tx, tables })),
				).toContain("transaction");
			});
			expect(
				await reasonOf(() =>
					drizzleProvider({ db: proxy(async () => ({ rows: [] })), tables }),
				),
			).toContain("pool");
			expect(
				await reasonOf(() =>
					drizzleProvider({
						db,
						tables: { Accounts: sqliteTable("a", { id: text("id") }) },
					}),
				),
			).toContain("different dialects");

			for (const [statement, word] of [
				["set sql_mode = ''", "strict"],
				[
					"set sql_mode = 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES'",
					"NO_BACKSLASH_ESCAPES",
				],
				[
					"set sql_mode = 'STRICT_TRANS_TABLES,PAD_CHAR_TO_FULL_LENGTH'",
					"PAD_CHAR_TO_FULL_LENGTH",
				],
				["set names latin1", "character_set_client"],
				["set autocommit = 0", "autocommit"],
			] as const) {
				const { pool, provider } = sessionOf(statement);
				expect(
					await reasonOf(() => provider.count(accountContext())),
				).toContain(word);
				await pool.end();
			}
		});

		it("refuses a ci collation on a unique column (#681)", async () => {
			for (const collation of ["utf8mb4_general_ci", "utf8mb4_bin"]) {
				await scratch.pool.query("drop table if exists loose");
				await scratch.pool.query(
					`create table loose (id varchar(255) collate utf8mb4_0900_bin primary key, email varchar(255) collate ${collation}, name varchar(255))`,
				);
				const provider = drizzleProvider({
					db: drizzle(scratch.pool),
					tables: {
						Accounts: mysqlTable("loose", {
							id: varchar("id", { length: 255 }).primaryKey(),
							email: varchar("email", { length: 255 }).unique(),
							name: varchar("name", { length: 255 }),
						}),
					},
				});
				expect(
					await reasonOf(() => provider.count(accountContext())),
				).toContain(collation);
			}
		});

		it("stores and reads every kind of key (#681)", async () => {
			class Member extends entityOf(
				blueprintOf((ctx) => ({
					name: ctx.string,
					email: ctx.email,
					age: ctx.optionalOf(ctx.integer),
					score: ctx.number,
					active: ctx.boolean,
					born: ctx.optionalOf(ctx.date),
					address: ctx.optionalOf(blueprintOf((c) => ({ city: c.string }))),
					tags: ctx.listOf(ctx.string),
				})),
				{ name: "Member", unique: ["email"] },
			) {}
			const table = drizzleTableOf(Member, {
				dialect: "mysql",
				indexes: { byAge: { where: ["age"], orderBy: "name" } },
			});
			for (const statement of ddlOf(table)) await scratch.pool.query(statement);
			const Members = repositoryOf({
				entity: Member,
				actions: ["create", "findById", "findMany"],
				provider: drizzleProvider({
					db: drizzle(scratch.pool),
					tables: { Member: table },
				}),
			});
			const member = new Member({
				name: "Ana",
				email: "ana@example.com",
				age: 30,
				score: 1.5,
				active: false,
				born: "1969-07-20",
				address: { city: "Rio" },
				tags: ["a", "b"],
			});
			await Members.create(member);
			const found = await Members.findById(member.id);
			expect(found?.toJSON()).toEqual(member.toJSON());
			const listed = await Members.findMany({
				where: { email: "ana@example.com" },
				orderBy: [{ key: "createdAt", direction: "desc" }],
			});
			expect(listed.map((each) => each.id)).toEqual([member.id]);
		});

		it("refuses a value over its column, with path (#681)", async () => {
			await scratch.pool.query(
				"create table short (id varchar(255) primary key, name varchar(10), name_folded varchar(10)) collate utf8mb4_0900_bin",
			);
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: {
					Short: mysqlTable("short", {
						id: varchar("id", { length: 255 }).primaryKey(),
						name: varchar("name", { length: 10 }),
						nameFolded: varchar("name_folded", { length: 10 }),
					}),
				},
				text: { Short: ["name"] },
			});
			class Short extends entityOf(
				blueprintOf((ctx) => ({ name: ctx.string })),
			) {}
			const context = {
				entity: Short,
				name: "Short",
				unique: ["id"],
				env: {},
			} as unknown as RepositoryContext;
			// Characters are counted, not UTF-16 units.
			await provider.insert(context, { id: "a", name: "\u{1F600}".repeat(10) });
			for (const [name, word] of [
				["x".repeat(11), '"name" has 11'],
				["ß".repeat(6), "folded text"],
			] as const) {
				const error = await provider
					.insert(context, { id: "b", name })
					.catch((caught: unknown) => caught);
				expect(error).toBeInstanceOf(InvalidRepositoryQuery);
				const { details } = error as {
					details: {
						reason: string;
						issues: { code: string; path: string[] }[];
					};
				};
				expect(details.reason).toContain(word);
				expect(details.issues.map(({ code, path }) => [code, path])).toEqual([
					["invalid_value", ["name"]],
				]);
			}
			const [rows] = await scratch.pool.query("select id from short");
			expect(rows as unknown).toEqual([{ id: "a" }]);
		});

		it("a generated id comes back (#681)", async () => {
			class Ticket extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ id: Serial, name: "Ticket" },
			) {}
			const table = drizzleTableOf(Ticket, { dialect: "mysql" });
			for (const statement of ddlOf(table)) await scratch.pool.query(statement);
			const Tickets = repositoryOf({
				entity: Ticket,
				actions: ["create", "findById"],
				provider: drizzleProvider({
					db: drizzle(scratch.pool),
					tables: { Ticket: table },
				}),
			});
			const first = new Ticket({ title: "a" });
			const second = new Ticket({ title: "b" });
			await Tickets.create(first);
			await Tickets.create(second);
			expect([first.id, second.id]).toEqual([1, 2] as never);
			expect((await Tickets.findById(second.id))?.title).toBe("b");
		});

		it("refuses search (#681)", async () => {
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: contractTables(),
			});
			expect(provider.capabilities.search).toBe(false);
			const error = await provider
				.count(accountContext(), {
					search: { index: "byName", words: ["a"] },
				} as never)
				.catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
		});

		it("an object in where binds nothing by id (#681)", async () => {
			await empty();
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: contractTables(),
			});
			const context = accountContext();
			await provider.insert(context, {
				id: "1",
				email: "a@b.co",
				name: "Ana",
			});
			for (const id of [1, true, { in: [1, ["1"]] }])
				expect(
					await provider.findMany(context, { where: { id } as never }),
				).toEqual([]);
			expect(await provider.count(context)).toBe(1);
		});
	});
}
