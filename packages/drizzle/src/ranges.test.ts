import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as pglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import { createStatementsOf, type DdlDialect } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

class Reading extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		serial: ctx.optional.string,
		code: ctx.optional.string,
		rank: ctx.optional.integer,
		level: ctx.optional.number,
		weight: ctx.optional.number,
		at: ctx.optional.dateTime,
		day: ctx.optional.date,
	})),
	{ name: "Reading" },
) {}

const uuid = (n: string) => `0190a6a0-0000-7000-8000-00000000000${n}`;
const ROWS = [
	{ serial: uuid("a"), code: "a", rank: -1, level: 1, weight: 0.5 },
	{ serial: uuid("1"), code: "B", rank: 0, level: 2, weight: 1.5 },
	{ code: "b", rank: 32_767, level: -2, day: "2027-01-01" },
	{ serial: uuid("f"), code: "é", weight: -3, day: "2027-02-01" },
	{ code: "Zé", at: "2027-01-01T00:00:00.000Z", tenant: "T" },
	{ code: "z", at: "2027-01-01T03:00:00.000Z", tenant: "u" },
].map((row, index) => ({
	id: `r${index}`,
	createdAt: "2027-01-01T00:00:00.000Z",
	tenant: "t",
	...row,
}));

/** Ranges over every kind of column, at values and between them. */
const RANGES: readonly Record<string, object>[] = [
	{ serial: { gte: uuid("1"), lt: uuid("f") } },
	// Not a uuid: compared as a text, where Postgres would refuse the query.
	{ serial: { gt: "0" } },
	{ serial: { gt: "x" } },
	{ code: { gte: "B", lte: "b" } },
	{ code: { gt: "a" } },
	{ code: { lt: "Zé" } },
	{ rank: { gt: -1, lte: 32_767 } },
	{ rank: { lt: 40_000 } },
	{ rank: { gte: -40_000 } },
	{ rank: { gt: 40_000 } },
	// A fraction, on a column of integers.
	{ level: { gt: 1.5 } },
	{ level: { gte: -2.5, lt: 1.5 } },
	{ level: { lte: -1.5 } },
	{ level: { gt: 1, lte: 2 } },
	{ weight: { gt: -3 } },
	{ weight: { gte: 0.5, lt: 1.5 } },
	{ at: { gt: "2027-01-01T00:00:00Z" } },
	{ at: { lte: "2027-01-01T00:00:00-03:00" } },
	{ day: { gte: "2027-01-01", lt: "2027-02-01" } },
	{ tenant: { gte: "t" } },
	{ tenant: { lt: "t" } },
	{ code: { gte: "" }, rank: { gte: 0 } },
];

/** `or` and `not` over every kind of column, on values it holds and cannot hold. */
const CHOICES: readonly Record<string, unknown>[] = [
	{ serial: { not: uuid("1") } },
	{ code: { not: "a" } },
	{ code: { not: { in: ["a", "é"] } } },
	{ code: { not: { in: [] } } },
	{ code: { not: { in: ["a", undefined] } } },
	{ rank: { not: 0 } },
	{ rank: { not: 40_000 } },
	{ rank: { not: { in: [-1, 40_000] } } },
	{ level: { not: 1.5 } },
	{ level: 1.5 },
	{ level: { in: [1.5, 2] } },
	{ weight: { not: 0.5 } },
	{ at: { not: "2027-01-01T00:00:00.000Z" } },
	{ day: { not: "2027-01-01" } },
	{ or: [] },
	{ or: [{ rank: undefined }] },
	{ or: [{ rank: 0 }, { level: 1 }] },
	{ or: [{ rank: 0 }, { rank: { gte: 0 } }, { level: 2 }] },
	{ or: [{ rank: 0, level: 1 }, { rank: null }, { code: "é" }] },
	{ or: [{ rank: 40_000 }, { day: { gt: "2027-01-01" } }] },
	{ rank: { gte: 0 }, or: [{ level: { not: 2 } }, { weight: { lt: 0 } }] },
];

/** Conditions of a branch on the key of the tenant, beside that of the call. */
const TENANTS: readonly Record<string, unknown>[] = [
	{ tenant: "t", or: [{ tenant: "T" }, { rank: 0 }] },
	{ tenant: "t", or: [{ tenant: { not: "t" } }, { rank: 0 }] },
	{ tenant: "t", or: [{ tenant: { not: "T" } }] },
	{ tenant: "t", or: [{ tenant: { in: ["T", "u"] } }] },
];

const pgTable = () =>
	pg.pgTable("reading", {
		id: pg.text().primaryKey(),
		createdAt: pg.text(),
		updatedAt: pg.text(),
		tenant: pg.varchar(),
		serial: pg.uuid(),
		code: pg.text(),
		rank: pg.smallint(),
		level: pg.integer(),
		weight: pg.doublePrecision(),
		at: pg.timestamp({ withTimezone: true, mode: "date" }),
		day: pg.date(),
	});
const PG_DDL = `CREATE TABLE reading (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, tenant varchar, serial uuid, code text, rank smallint, level integer, weight double precision, at timestamptz, day date)`;

/** The DDL of `table`, as `createTables` runs it. */
const statementsOf = (db: object, table: unknown): string[] => {
	const { dialect } = db as { dialect: DdlDialect };
	return createStatementsOf([table], dialect, !("resultKind" in db));
};

interface Store {
	readonly provider: IRepositoryProvider;
	/** The plan of a query over the tables of `over`. */
	readonly over: (
		entity: typeof Reading,
		table: never,
	) => Promise<IRepositoryProvider>;
	readonly plan: (query: string) => Promise<string>;
}

const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_ranges_test_${process.pid}`;
const closing: (() => Promise<unknown>)[] = [];
afterAll(async () => {
	for (const close of closing) await close();
});

const stores: Record<string, () => Promise<Store>> = {
	sqlite: async () => {
		const client = new Database(":memory:");
		client.run(
			"CREATE TABLE reading (id TEXT PRIMARY KEY, createdAt TEXT, updatedAt TEXT, tenant TEXT COLLATE NOCASE, serial TEXT, code TEXT COLLATE NOCASE, rank INTEGER, level INTEGER, weight REAL, at TEXT, day TEXT)",
		);
		const table = lite.sqliteTable("reading", {
			id: lite.text().primaryKey(),
			createdAt: lite.text(),
			updatedAt: lite.text(),
			tenant: lite.text(),
			serial: lite.text(),
			code: lite.text(),
			rank: lite.integer(),
			level: lite.integer(),
			weight: lite.real(),
			at: lite.text(),
			day: lite.text(),
		});
		const db = sqlite(client);
		return {
			provider: drizzleProvider({ db, tables: { Reading: table } }),
			over: async (_, given) => {
				for (const one of statementsOf(db, given)) client.run(one);
				return drizzleProvider({ db, tables: { Reading: given } });
			},
			plan: async (query) =>
				JSON.stringify(client.query(`EXPLAIN QUERY PLAN ${query}`).all()),
		};
	},
	pglite: async () => {
		const client = new PGlite();
		closing.push(() => client.close());
		await client.exec(PG_DDL);
		const db = pglite(client);
		return {
			provider: drizzleProvider({ db, tables: { Reading: pgTable() } }),
			over: async (_, given) => {
				for (const one of statementsOf(db, given)) await client.exec(one);
				return drizzleProvider({ db, tables: { Reading: given } });
			},
			plan: async (query) => {
				await client.exec("SET enable_seqscan = off");
				return JSON.stringify((await client.query(`EXPLAIN ${query}`)).rows);
			},
		};
	},
	...(url === undefined
		? {}
		: {
				"a Postgres server": async () => {
					const client = new SQL(url, {
						max: 1,
						connection: { search_path: schema },
					} as never);
					closing.push(async () => {
						await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
						await client.close();
					});
					await client.unsafe(`CREATE SCHEMA ${schema}`);
					await client.unsafe(PG_DDL);
					const db = server({ client });
					return {
						provider: drizzleProvider({ db, tables: { Reading: pgTable() } }),
						over: async (_: typeof Reading, given: never) => {
							for (const one of statementsOf(db, given))
								await client.unsafe(one);
							return drizzleProvider({ db, tables: { Reading: given } });
						},
						plan: async (query: string) => {
							await client.unsafe("SET enable_seqscan = off");
							return JSON.stringify(await client.unsafe(`EXPLAIN ${query}`));
						},
					};
				},
			}),
};

const contextOf = (scoped: boolean) =>
	({
		entity: Reading,
		name: "Reading",
		unique: ["id"],
		env: {},
		...(scoped ? { scope: { key: "tenant", context: "tenant" } } : {}),
	}) as unknown as RepositoryContext;

for (const [name, open] of Object.entries(stores)) {
	describe(`ranges on ${name}`, () => {
		const opened = open();

		it("each kind of column gives the rows inMemoryProvider gives (#659, #661)", async () => {
			const { provider } = await opened;
			const memory = inMemoryProvider();
			for (const row of ROWS) {
				await provider.insert(contextOf(false), row);
				await memory.insert(contextOf(false), row);
			}
			for (const scoped of [false, true]) {
				const context = contextOf(scoped);
				for (const where of [
					...RANGES,
					...CHOICES,
					...(scoped ? TENANTS : []),
				]) {
					for (const orderBy of [[{ key: "id" }], [{ key: "code" }]]) {
						// NOCASE is how that column of SQLite is ordered too.
						if (name === "sqlite" && orderBy[0]?.key === "code") continue;
						const query = { where, orderBy };
						const read = async (from: IRepositoryProvider) => ({
							where,
							ids: (await from.findMany(context, query)).map(({ id }) => id),
							count: await from.count(context, query),
						});
						expect(await read(provider)).toEqual(await read(memory));
					}
				}
			}
		});

		it("an index of an order alone, as drizzleTableOf makes it, serves a range (#659)", async () => {
			const { over, plan } = await opened;
			const indexes = { byCode: { where: [], orderBy: "code" } } as const;
			const table = drizzleTableOf(Reading, {
				dialect: name === "sqlite" ? "sqlite" : "postgres",
				name: "indexed_readings",
				indexes,
			} as never);
			const Readings = repositoryOf({
				entity: Reading,
				provider: await over(Reading, table as never),
				actions: ["create", "findMany", "explain"],
				scans: "reject",
				indexes,
			});
			for (const code of ["a", "b", "c"]) {
				await Readings.create({ tenant: "t", code });
			}
			const query = {
				where: { code: { gt: "a" } },
				orderBy: [{ key: "code" }],
			} as const;
			expect((await Readings.findMany(query)).map(({ code }) => code)).toEqual([
				"b",
				"c",
			]);
			expect(await Readings.explain(query)).toEqual({
				access: "index",
				index: "byCode",
			});
			const collation = name === "sqlite" ? "BINARY" : '"C"';
			expect(
				await plan(
					`SELECT * FROM indexed_readings WHERE code ${name === "sqlite" ? `> 'a' COLLATE ${collation}` : `COLLATE ${collation} > 'a'`}`,
				),
			).toContain("indexed_readings_by_code");
		});
	});
}
