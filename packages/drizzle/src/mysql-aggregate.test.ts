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
	InvalidRepositoryQuery,
	inMemoryProvider,
	RepositoryUniqueViolation,
	repositoryOf,
} from "@afora/core";
import type {
	IRepositoryProvider,
	ProviderAggregation,
	RepositoryContext,
} from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { MySqlDialect, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle as pglite } from "drizzle-orm/pglite";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* `aggregate` and the writes of many rows over MySQL and MariaDB (#681). */

setDefaultTimeout(60_000);

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		code: ctx.optional.string,
		weight: ctx.optional.number,
		price: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		units: ctx.optional.integer,
		at: ctx.optional.dateTime,
	})),
	{ name: "Entry", unique: ["code"] },
) {}

const context = {
	entity: Entry,
	name: "Entry",
	unique: ["id", "code"],
	env: {},
} as unknown as RepositoryContext;

const entriesOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Entry,
		actions: ["create", "aggregate"],
		provider,
	});

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`many rows on ${server}`, () => {
		let scratch: ScratchDatabase;
		const table = drizzleTableOf(Entry, { dialect: "mysql" });
		const provider = () =>
			drizzleProvider({ db: drizzle(scratch.pool), tables: { Entry: table } });

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "many");
			for (const statement of createStatementsOf(
				[table],
				new MySqlDialect() as never,
			))
				await scratch.pool.query(statement);
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		const empty = () => scratch.pool.query("delete from entry");

		/** The same entries, stored and in memory. */
		const both = async (rows: readonly Record<string, unknown>[]) => {
			await empty();
			const stores = [
				entriesOf(provider()),
				entriesOf(inMemoryProvider()),
			] as const;
			for (const row of rows) {
				const entry = new Entry(row as never);
				for (const store of stores) await store.create(entry);
			}
			return stores;
		};

		it("float and amount sums match memory (#681)", async () => {
			const floats = [
				0.1, 0.2, -0.3, 1e-13, 1.234567890123456e-13, 9007199254740992,
				123456789.12345678, 1e33, -1e33, 7,
			];
			const [stored, memory] = await both(
				floats.map((weight, index) => ({
					weight,
					price: {
						amount: index * 1001 - 3000,
						currency: index % 2 ? "BRL" : "USD",
					},
					units: index - 4,
				})),
			);
			for (const by of [[], [{ currency: "price" }]]) {
				const options = {
					by,
					give: {
						weight: { sum: "weight" },
						mean: { avg: "weight" },
						lightest: { min: "weight" },
						units: { sum: "units" },
						weights: { countDistinct: "weight" },
						...(by.length === 0
							? {}
							: {
									total: { sum: "price" },
									average: { avg: "price" },
									least: { min: "price" },
									most: { max: "price" },
								}),
					},
				} as never;
				expect(await stored.aggregate(options)).toEqual(
					await memory.aggregate(options),
				);
			}
		});

		it("a float out of range is refused (#681)", async () => {
			for (const weight of [1e34, -1e40, 1e-14, -5e-20]) {
				const [stored] = await both([{ weight: 1 }, { weight }]);
				const error = await stored
					.aggregate({ give: { sum: { sum: "weight" } } })
					.catch((caught: unknown) => caught);
				expect(error).toBeInstanceOf(InvalidRepositoryQuery);
				expect((error as { message: string }).message).toContain("1e34");
				expect(
					await stored.aggregate({ give: { most: { max: "weight" } } }),
				).toEqual([{ most: Math.max(1, weight) }]);
			}
		});

		it("periods by zone match Postgres (#681)", async () => {
			const client = new PGlite();
			const postgres = drizzleTableOf(Entry, { dialect: "postgres" });
			for (const statement of createStatementsOf(
				[postgres],
				new PgDialect() as never,
			))
				await client.exec(statement);
			await empty();
			const stores = [
				entriesOf(provider()),
				entriesOf(
					drizzleProvider({
						db: pglite(client),
						tables: { Entry: postgres },
					}),
				),
			] as const;
			for (const at of [
				"1965-04-25T06:59:59.999Z",
				"1969-12-31T23:59:59.500Z",
				"2026-11-01T05:30:00.000Z",
				"2026-11-01T06:30:00.000Z",
				"2026-03-08T07:00:00.000Z",
				undefined,
			]) {
				const entry = new Entry({ at });
				for (const store of stores) await store.create(entry);
			}
			for (const zone of [
				"America/New_York",
				"Australia/Lord_Howe",
				"Asia/Kathmandu",
				"UTC",
			])
				for (const every of ["hour", "day", "week", "month", "year"]) {
					const options = {
						by: [{ key: "at", every, zone }],
						give: { n: "count", first: { min: "at" } },
					} as never;
					expect(await stores[0].aggregate(options)).toEqual(
						await stores[1].aggregate(options),
					);
				}
			await client.close();
		});

		it("periods of a date and time kept as text follow its offset (#681)", async () => {
			await scratch.pool.query(
				"create table if not exists texts (id varchar(255) collate utf8mb4_0900_bin primary key, at varchar(40))",
			);
			await scratch.pool.query(
				"insert into texts values ('1', '2026-01-01T00:30:00+05:45'), ('2', '2025-12-31T23:00:00.000-03:00'), ('3', '2026-01-01T00:30:00Z')",
			);
			const texts = drizzleProvider({
				db: drizzle(scratch.pool),
				tables: {
					Entry: mysqlTable("texts", {
						id: varchar("id", { length: 255 }).primaryKey(),
						at: varchar("at", { length: 40 }),
					}),
				},
			});
			const groups = await texts.aggregate?.(context, {}, {
				by: [{ key: "at", every: "hour", offsets: [{ from: 0, seconds: 0 }] }],
				give: [],
				limit: 10,
			} as ProviderAggregation);
			expect(groups?.flatMap(({ by }) => by).sort()).toEqual([
				"2025-12-31T18:00:00+00:00",
				"2026-01-01T00:00:00+00:00",
				"2026-01-01T02:00:00+00:00",
			]);
		});

		const rowsOf = async () => {
			const [rows] = await scratch.pool.query(
				"select id, code, units from entry order by id",
			);
			return rows as { id: string; code: string; units: number }[];
		};

		const seed = async (count: number) => {
			await empty();
			const store = provider();
			for (let index = 0; index < count; index++)
				await store.insert(context, {
					id: `${index}`,
					code: `c${index}`,
					units: 1,
					createdAt: "2026-01-01T00:00:00.000Z",
				});
			return store;
		};

		it("writeMany over its limit writes nothing (#681)", async () => {
			const store = await seed(5);
			const before = await rowsOf();
			for (const change of [
				{ deltas: { units: 1 } },
				{ set: { units: 9 } },
				{ remove: true },
			]) {
				expect(
					await store.writeMany?.(context, {}, { limit: 4, ...change }),
				).toBeUndefined();
				await store.transaction?.(async (tx) => {
					expect(
						await tx.writeMany?.(context, {}, { limit: 4, ...change }),
					).toBeUndefined();
				});
				expect(await rowsOf()).toEqual(before);
			}
			expect(
				await store.writeMany?.(context, {}, { limit: 5, set: { units: 2 } }),
			).toEqual({ count: 5 });
		});

		it("writeMany is all or nothing when a row cannot be written (#681)", async () => {
			const store = await seed(3);
			const before = await rowsOf();
			// The first takes the code, the second finds it taken.
			await expect(
				store.writeMany?.(
					context,
					{},
					{ limit: 5, set: { code: "same" } },
				) as Promise<unknown>,
			).rejects.toBeInstanceOf(RepositoryUniqueViolation);
			const bounds = { units: { minimum: 0, maximum: 2 } };
			await store.patch?.(context, "2", { units: 2 });
			expect(
				await store.writeMany?.(
					context,
					{},
					{ limit: 5, deltas: { units: 1 }, bounds },
				),
			).toEqual({ count: 0, outside: ["units"] });
			const after = await rowsOf();
			expect(after.map((row) => row.code)).toEqual(
				before.map((row) => row.code),
			);
			expect(after.map((row) => row.units)).toEqual([1, 1, 2]);
		});

		it("writeMany refuses a value over its column, and writes none (#681)", async () => {
			const store = await seed(2);
			const before = await rowsOf();
			const error = await (
				store.writeMany as NonNullable<typeof store.writeMany>
			)(context, {}, { limit: 5, set: { code: "x".repeat(256) } }).catch(
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
			expect(
				(error as { details: { issues: { path: string[] }[] } }).details.issues,
			).toMatchObject([{ path: ["code"] }]);
			expect(await rowsOf()).toEqual(before);
		});
	});
}
