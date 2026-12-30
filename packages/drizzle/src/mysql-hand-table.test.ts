import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryCursor,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import {
	customType,
	date,
	datetime,
	decimal,
	double,
	int,
	mysqlTable,
	timestamp,
	varbinary,
	varchar,
	year,
} from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { drizzleProvider } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* Tables written by hand, and what a caller may hand the provider (#681). */

// biome-ignore lint/suspicious/noExplicitAny: values and contexts of many shapes
type Any = any;

class Note extends entityOf(
	blueprintOf((ctx) => ({
		owner: ctx.string,
		body: ctx.string,
		count: ctx.number,
	})),
	{ name: "Note" },
) {}

const context = (more: Partial<RepositoryContext> = {}): RepositoryContext =>
	({
		entity: Note,
		name: "Notes",
		unique: ["id"],
		env: {},
		...more,
	}) as RepositoryContext;

const binary = (name: string, type: string) =>
	customType<{ data: string }>({
		dataType: () => `${type} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`,
	})(name);

/** Declared with no collation: the database gives the column its own. */
const plain = mysqlTable("plain_notes", {
	id: binary("id", "varchar(255)").primaryKey(),
	owner: varchar("owner", { length: 255 }),
	body: varchar("body", { length: 255 }),
	count: int("count"),
});

/** Declared binary, over a table of the database that is not. */
const declared = mysqlTable("plain_notes", {
	id: binary("id", "varchar(255)").primaryKey(),
	owner: binary("owner", "varchar(255)"),
	body: binary("body", "varchar(255)"),
	count: int("count"),
});

const serialised = customType<{ data: unknown; driverData: string }>({
	dataType: () => "varchar(255)",
	toDriver: (value) => JSON.stringify(value),
});

const kinds = mysqlTable("kinds", {
	id: binary("id", "varchar(255)").primaryKey(),
	owner: varchar("owner", { length: 255 }),
	body: serialised("body"),
	count: int("count"),
	amount: decimal("amount", { precision: 10, scale: 2 }),
	born: year("born"),
	at: datetime("at", { mode: "date", fsp: 3 }),
	day: date("day", { mode: "string" }),
	raw: varbinary("raw", { length: 16 }),
});

const DDL = [
	// The collation of the database, which takes texts that differ for the same.
	"CREATE TABLE plain_notes (id varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin PRIMARY KEY, owner varchar(255), body varchar(255), `count` int, KEY plain_notes_owner (owner))",
	"CREATE TABLE kinds (id varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin PRIMARY KEY, owner varchar(255), body varchar(255), `count` int, amount decimal(10,2), born year, at datetime(3), day date, raw varbinary(16))",
];

const OTHERS = ["Bob", "bób", "bob "] as const;

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`hand-written tables on ${server}`, () => {
		let scratch: ScratchDatabase;
		let address: string;

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "hand");
			for (const statement of DDL) await scratch.pool.query(statement);
			const [rows] = await scratch.pool.query("select database() as name");
			const target = new URL(url as string);
			target.pathname = (rows as { name: string }[])[0]?.name as string;
			address = target.href;
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		const seed = async () => {
			await scratch.pool.query("delete from plain_notes");
			await scratch.pool.query(
				"insert into plain_notes values ('1', 'bob', 'secret', 1)",
			);
		};
		const stored = async () => {
			const [rows] = await scratch.pool.query("select * from plain_notes");
			return rows as Any[];
		};
		const over = (table: object): Any =>
			drizzleProvider({ db: drizzle(scratch.pool), tables: { Notes: table } });

		for (const [kind, table] of [
			["declared plain", plain],
			["declared binary", declared],
		] as const) {
			it(`compares a text byte for byte in where, in, or, patch, writeMany and aggregate, ${kind} (#681)`, async () => {
				await seed();
				const provider = over(table);
				const notes = context();
				for (const other of OTHERS) {
					for (const where of [{ owner: other }, { owner: { in: [other] } }]) {
						expect(await provider.findMany(notes, { where })).toEqual([]);
						expect(await provider.count(notes, { where })).toBe(0);
						expect(
							await provider.patch(notes, "1", { body: "taken" }, { where }),
						).toBeUndefined();
						expect(
							await provider.writeMany(
								notes,
								{ where },
								{ set: { body: "taken" }, limit: 10 },
							),
						).toEqual({ count: 0 });
						expect(
							await provider.writeMany(
								notes,
								{ where },
								{ remove: true, limit: 10 },
							),
						).toEqual({ count: 0 });
						expect(
							await provider.aggregate(
								notes,
								{ where },
								{ by: [{ key: "owner" }], give: [], limit: 10 },
							),
						).toEqual([]);
					}
					expect(
						await provider.count(notes, { where: { owner: { not: other } } }),
					).toBe(1);
				}
				expect((await stored())[0]?.body).toBe("secret");
				expect(await provider.count(notes, { where: { owner: "bob" } })).toBe(
					1,
				);
			});

			it(`orders, ranges and groups a text by code point, ${kind} (#681)`, async () => {
				await seed();
				await scratch.pool.query(
					"insert into plain_notes values ('2', 'Bob', 'x', 1), ('3', 'bób', 'x', 1), ('4', 'bob ', 'x', 1)",
				);
				const provider = over(table);
				const notes = context();
				const owners = async (query: Any) =>
					(await provider.findMany(notes, query)).map((row: Any) => row.owner);
				const all = ["Bob", "bob", "bob ", "bób"];
				expect(await owners({ orderBy: [{ key: "owner" }] })).toEqual(all);
				expect(
					await owners({
						orderBy: [{ key: "owner" }, { key: "id" }],
						after: ["bob", "1"],
					}),
				).toEqual(["bob ", "bób"]);
				expect(
					await owners({
						where: { owner: { lt: "a" } },
						orderBy: [{ key: "owner" }],
					}),
				).toEqual(["Bob"]);
				expect(
					await owners({ where: { owner: { startsWith: "B", exact: true } } }),
				).toEqual(["Bob"]);
				expect(
					await owners({ group: { key: "owner", limit: 1 } }),
				).toHaveLength(4);
				expect(
					await provider.findMany(notes, {
						group: { key: "owner", count: true },
					}),
				).toHaveLength(4);
				const [found] = await provider.aggregate(
					notes,
					{},
					{
						by: [],
						give: [{ key: "owner", give: "distinct" }],
						limit: 10,
					},
				);
				expect(found.give).toEqual([4]);
			});
		}

		it("refuses counters whose column takes two names for one (#681)", async () => {
			await scratch.pool.query(
				"create table if not exists afora_sequences (counter varchar(255) primary key, value bigint not null)",
			);
			const provider = over(plain);
			await expect(
				provider.insert(context({ sequences: { count: {} } }), {
					id: "9",
					owner: "a",
				}),
			).rejects.toBeInstanceOf(InvalidRepositoryDeclaration);
		});

		const bad = (): [string, unknown][] => [
			["SQL of its own", { toSqlString: () => "database()" }],
			["a list", ["a", "b"]],
			["an object", { a: 1 }],
		];

		it("writes no value that is not of the kind of its column (#681)", async () => {
			await seed();
			const provider = over(plain);
			const notes = context();
			const refused = async (work: Promise<unknown>) =>
				await expect(work).rejects.toBeInstanceOf(InvalidRepositoryQuery);
			for (const [, value] of bad()) {
				const row = { id: "2", owner: "a", body: value, count: 1 };
				await refused(provider.insert(notes, row));
				await refused(provider.update(notes, { ...row, id: "1" }));
				await refused(provider.patch(notes, "1", { body: value }));
				await refused(
					provider.writeMany(notes, {}, { set: { body: value }, limit: 10 }),
				);
				await refused(
					provider.increment(
						notes,
						"1",
						{ count: 1 },
						{ set: { body: value } },
					),
				);
				await refused(provider.increment(notes, "1", { count: value }));
				await refused(
					provider.increment(notes, "2", { count: 1 }, { create: row }),
				);
				await refused(
					provider.writeMany(
						notes,
						{},
						{ deltas: { count: value }, limit: 10 },
					),
				);
			}
			expect(await stored()).toEqual([
				{ id: "1", owner: "bob", body: "secret", count: 1 },
			]);
		});

		it("writes what the serialiser of a column of your own gives (#681)", async () => {
			const provider = over(kinds);
			await provider.insert(context(), { id: "s", body: { a: 1 } });
			const [rows] = await scratch.pool.query(
				"select body from kinds where id = 's'",
			);
			expect((rows as Any[])[0]?.body).toBe('{"a":1}');
		});

		it("takes a decimal, a year, a date and bytes, and no other kind for them (#681)", async () => {
			await scratch.pool.query("delete from kinds");
			const provider = over(kinds);
			const notes = context();
			await provider.insert(notes, {
				id: "k",
				count: 1,
				amount: "1.50",
				born: 2001,
				day: "2024-02-03",
				raw: new Uint8Array([1]),
			});
			for (const where of [
				{ amount: "1.50" },
				{ amount: 1.5 },
				{ born: 2001 },
				{ day: "2024-02-03" },
			])
				expect(await provider.count(notes, { where })).toBe(1);
			for (const where of [
				{ amount: "1.5abc" },
				{ amount: true },
				{ born: "2001abc" },
				{ raw: 1 },
			])
				expect(await provider.count(notes, { where })).toBe(0);
			for (const set of [
				{ amount: "1abc" },
				{ born: "2001abc" },
				{ day: "tomorrow" },
				{ raw: 1 },
			])
				await expect(provider.patch(notes, "k", set)).rejects.toBeInstanceOf(
					InvalidRepositoryQuery,
				);
		});

		it("answers a date outside years 0000 to 9999 without the server (#681)", async () => {
			const provider = over(kinds);
			const notes = context();
			for (const at of [
				"+010000-01-01T00:00:00.000Z",
				"-000001-01-01T00:00:00.000Z",
			]) {
				for (const where of [{ at }, { at: { gt: at } }, { day: at }])
					expect(await provider.findMany(notes, { where })).toEqual([]);
				await expect(
					provider.findMany(notes, { orderBy: [{ key: "at" }], after: [at] }),
				).rejects.toBeInstanceOf(InvalidRepositoryCursor);
				await expect(provider.patch(notes, "k", { at })).rejects.toBeInstanceOf(
					InvalidRepositoryQuery,
				);
				await expect(
					provider.count(context({ expiry: { key: "at" } } as Any), {
						now: at,
					}),
				).rejects.toBeInstanceOf(InvalidRepositoryQuery);
			}
		});

		for (const [type, column] of [
			["datetime", datetime("seen", { mode: "date" })],
			["datetime(2)", datetime("seen", { mode: "date", fsp: 2 })],
			["timestamp", timestamp("seen", { mode: "date", fsp: 3 })],
		] as const) {
			it(`refuses a ${type} column as the repository is declared (#681)`, () => {
				const table = mysqlTable("dated", {
					id: binary("id", "varchar(255)").primaryKey(),
					seen: column,
				});
				expect(() => over(table)).toThrow(InvalidRepositoryDeclaration);
				try {
					over(table);
				} catch (error) {
					expect(
						(error as { details: { reason: string } }).details.reason,
					).toContain('datetime("seen", { mode: "date", fsp: 3 })');
				}
			});
		}

		it("refuses a date column of the database that rounds or moves (#681)", async () => {
			for (const type of ["datetime", "timestamp(3) null"]) {
				await scratch.pool.query("drop table if exists dated");
				await scratch.pool.query(
					`create table dated (id varchar(255) character set utf8mb4 collate utf8mb4_0900_bin primary key, seen ${type})`,
				);
				const table = mysqlTable("dated", {
					id: binary("id", "varchar(255)").primaryKey(),
					seen: datetime("seen", { mode: "date", fsp: 3 }),
				});
				await expect(over(table).count(context())).rejects.toBeInstanceOf(
					InvalidRepositoryDeclaration,
				);
			}
			// The statement the message gives.
			await scratch.pool.query("ALTER TABLE `dated` MODIFY `seen` datetime(3)");
		});

		it("checks the session before it migrates or keeps the journal (#681)", async () => {
			const pool = createPool({ uri: address, connectionLimit: 2 });
			pool.on("connection", (connection) => {
				connection.query("set sql_mode = 'NO_BACKSLASH_ESCAPES'");
			});
			const provider = drizzleProvider({
				db: drizzle(pool),
				tables: { Notes: plain },
				migrations: "apply",
			}) as Any;
			const entry = {
				entity: "Note",
				checksum: "c",
				plan: {},
				appliedAt: "2026-01-01T00:00:00.000Z",
			};
			for (const work of [
				() => provider.migrate(context(), { entity: "Note", steps: [] }),
				() => provider.journal.record(entry),
				() => provider.journal.applied("Note", "c"),
			])
				await expect(work()).rejects.toBeInstanceOf(
					InvalidRepositoryDeclaration,
				);
			const [tables] = await scratch.pool.query(
				"show tables like 'afora_migrations'",
			);
			expect(tables).toEqual([]);
			await pool.end();
		});

		it("gives back the connection of a transaction that could not begin (#681)", async () => {
			await seed();
			const pool = createPool({ uri: address, connectionLimit: 1 });
			const provider = drizzleProvider({
				db: drizzle(pool),
				tables: { Notes: plain },
			}) as Any;
			const notes = context();
			// The session is read, and the application leaves a transaction open.
			await provider.count(notes);
			const left = await pool.getConnection();
			await left.query("begin");
			left.release();
			await expect(provider.patch(notes, "1", { body: "y" })).rejects.toThrow();
			const counted = await Promise.race([
				provider.count(notes),
				Bun.sleep(5000).then(() => "hung"),
			]);
			expect(counted).toBe(1);
			await pool.end();
		});
	});
}

/** A tenant, a unique key and an owner held in `char`, and a count in `int`. */
const fixed = mysqlTable("fixed", {
	id: binary("id", "varchar(255)").primaryKey(),
	owner: binary("owner", "varchar(20)"),
	body: binary("body", "varchar(20)"),
	count: double("count"),
});
const uuids = mysqlTable("uuids", {
	id: binary("id", "char(36)").primaryKey(),
	owner: binary("owner", "char(36)"),
	body: binary("body", "char(36)"),
	count: int("count"),
});
/** Cents in an `int`. */
const cents = customType<{ data: number; driverData: number }>({
	dataType: () => "int",
	toDriver: (value) => Math.round(value * 100),
	fromDriver: (value) => value / 100,
});
const priced = mysqlTable("priced", {
	id: binary("id", "varchar(255)").primaryKey(),
	owner: binary("owner", "varchar(20)"),
	body: binary("body", "varchar(20)"),
	count: cents("count"),
});
const collated = "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`char and integers on ${server}`, () => {
		let scratch: ScratchDatabase;
		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "fixed");
			await scratch.pool.query(
				`create table fixed (id varchar(255) ${collated} primary key, owner char(20) ${collated}, body char(20) ${collated}, count int)`,
			);
			await scratch.pool.query(
				`create table uuids (id char(36) ${collated} primary key, owner char(36) ${collated}, body char(36) ${collated} unique, count int)`,
			);
			await scratch.pool.query(
				`create table priced (id varchar(255) ${collated} primary key, owner varchar(20) ${collated}, body varchar(20) ${collated}, count int)`,
			);
		});
		afterAll(async () => {
			await scratch?.drop();
		});
		const store = () =>
			drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Note: fixed },
			});

		it("a UUID or a code in a char id, tenant or unique key is read and written (#681)", async () => {
			const uuid = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Note: uuids },
			});
			const at = context({
				unique: ["id", "body"],
				scope: { key: "owner", value: uuid },
			});
			const row = { id: uuid, owner: uuid, body: "gold", count: 1 };
			await provider.insert(at, row);
			expect(await provider.findOne(at, { where: { id: uuid } })).toEqual(row);
			expect(await provider.findOne(at, { where: { body: "gold" } })).toEqual(
				row,
			);
		});

		it("a key in a char column takes no space at its end, from the first write (#681)", async () => {
			const other = context({
				unique: ["id", "body"],
				scope: { key: "owner", value: "acme " },
			});
			const fresh = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Note: uuids },
			});
			await expect(
				fresh.insert(other, { id: "s", owner: "acme ", body: "x", count: 1 }),
			).rejects.toThrow(InvalidRepositoryQuery);
			await fresh.insert(context(), {
				id: "t",
				owner: "acme",
				body: "y",
				count: 1,
			});
			// What a tenant wrapper asks for one that differs by a space finds none.
			const where = { owner: "acme " };
			expect(await fresh.findMany(other, { where })).toEqual([]);
			expect(
				await fresh.findOne(other, { where: { ...where, id: "t" } }),
			).toBeUndefined();
		});

		it("a column of your own over int is judged by what it stores (#681)", async () => {
			const provider = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: { Note: priced },
			});
			const row = { id: "p", owner: "o", body: "b", count: 12.34 };
			await provider.insert(context(), row);
			expect(await provider.findOne(context(), { where: { id: "p" } })).toEqual(
				row,
			);
			await expect(
				provider.increment?.(context(), "p", { count: 0.5 }),
			).rejects.toThrow();
			const [rows] = await scratch.pool.query("select count from priced");
			expect(rows as unknown).toEqual([{ count: 1234 }]);
		});

		it("a space a char column would drop, and a fraction an int would round, are refused (#681)", async () => {
			const provider = store();
			const row = { id: "1", owner: "bob", body: "b", count: 1 };
			await provider.insert(context(), row);
			for (const work of [
				() => provider.insert(context(), { ...row, id: "2", owner: "bob " }),
				() => provider.insert(context(), { ...row, id: "2", count: 1.5 }),
				() => provider.update(context(), { ...row, count: 1.5 }),
				async () => provider.increment?.(context(), "1", { count: 0.5 }),
			])
				await expect(work()).rejects.toThrow();
			const [rows] = await scratch.pool.query(
				"select id, owner, count from fixed",
			);
			expect(rows as unknown).toEqual([{ id: "1", owner: "bob", count: 1 }]);
		});
	});
}
