import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	blueprintOf,
	entityOf,
	enumOf,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import * as my from "drizzle-orm/mysql-core";
import { drizzle as mysql2 } from "drizzle-orm/mysql2";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as pglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from ".";
import { createStatementsOf, type DdlDialect } from "./create-table";

/*
 * `aggregate` gives on SQLite and Postgres what it gives in memory (#663): on
 * PGlite, and on a Postgres server when `AFORA_POSTGRES_URL` names one. So do
 * MySQL and MariaDB (#681), when their variables name them.
 */

setDefaultTimeout(60_000);

class Sale extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		status: enumOf(["open", "paid"]),
		flag: ctx.optional.boolean,
		name: ctx.optional.string,
		total: ctx.money({ currency: "BRL" }),
		price: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		units: ctx.optional.integer,
		weight: ctx.optional.number,
		day: ctx.optional.date,
		at: ctx.optional.dateTime,
		until: ctx.optional.dateTime,
	})),
	{ name: "Sale", expires: { at: "until" } },
) {}

type Db = DrizzleProviderOptions["db"];
interface Store {
	readonly dialect: "sqlite" | "postgres" | "mysql";
	readonly db: Db;
	run(statement: string): Promise<void>;
}

const client = new PGlite();
const closing: (() => Promise<unknown>)[] = [() => client.close()];
afterAll(async () => {
	for (const close of closing) await close();
});

const stores: Record<string, () => Promise<Store>> = {
	sqlite: async () => {
		const db = new Database(":memory:");
		return {
			dialect: "sqlite",
			db: sqlite(db),
			run: async (statement) => void db.run(statement),
		};
	},
	pglite: async () => {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		return {
			dialect: "postgres",
			db: pglite(client),
			run: async (statement) => void (await client.exec(statement)),
		};
	},
};
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	const schema = `afora_aggregate_test_${process.pid}`;
	const pool = new SQL(url, {
		max: 4,
		connection: { search_path: schema },
	} as never);
	closing.push(async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.close();
	});
	stores["a Postgres server"] = async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.unsafe(`CREATE SCHEMA ${schema}`);
		return {
			dialect: "postgres",
			db: server({ client: pool }),
			run: async (statement) => void (await pool.unsafe(statement)),
		};
	};
}

for (const { name, url: server } of MYSQL_SERVERS) {
	if (server === undefined) continue;
	let scratch: ScratchDatabase | undefined;
	closing.push(async () => scratch?.drop());
	stores[name] = async () => {
		await scratch?.drop();
		scratch = await scratchDatabase(server, "aggregate");
		const { pool } = scratch;
		return {
			dialect: "mysql",
			db: mysql2(pool),
			run: async (statement) => void (await pool.query(statement)),
		};
	};
}

const salesOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Sale,
		actions: ["create", "delete", "aggregate"],
		provider,
		deletion: "soft",
	});

/** A generator of the same numbers in every run. */
function randomOf(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}

const ZONES = [
	"America/New_York",
	"America/Sao_Paulo",
	"Australia/Lord_Howe",
	"Asia/Kathmandu",
	"UTC",
];
const NAMES = ["a", "A", "á", "", "ｚ", "\u{1F600}", "1", "a "];

function saleOf(random: () => number, index: number) {
	const pick = <Value>(values: readonly Value[]) =>
		values[Math.floor(random() * values.length)] as Value;
	const maybe = <Value>(value: Value) => (random() < 0.2 ? undefined : value);
	// Around the changes of offset of 2018 and 2026, and before 1970.
	const time = pick([
		Date.UTC(2026, 9, 25),
		Date.UTC(2018, 10, 3),
		Date.UTC(2026, 2, 7),
		Date.UTC(1965, 3, 24),
	]);
	const at = new Date(time + Math.floor(random() * 14 * 864e5)).toISOString();
	return {
		tenant: pick(["t", "u"]),
		status: pick(["open", "paid"] as const),
		flag: maybe(random() < 0.5),
		name: maybe(pick(NAMES)),
		total: Math.floor((random() - 0.4) * 1e9),
		price: maybe({
			amount: Math.floor(random() * 1e6),
			currency: pick(["BRL", "USD"] as const),
		}),
		units: maybe(Math.floor((random() - 0.5) * 10)),
		weight: maybe(
			pick([
				random(),
				random() * 1e-9,
				(random() - 0.5) * 1e17,
				0.1,
				0.2,
				-0.3,
				7,
			]),
		),
		day: maybe(at.slice(0, 10)),
		at: maybe(at),
		until: index % 9 === 0 ? "2020-01-01T00:00:00.000Z" : undefined,
	};
}

const give = {
	n: "count",
	total: { sum: "total" },
	mean: { avg: "total" },
	unitsSum: { sum: "units" },
	unitsMean: { avg: "units" },
	weightSum: { sum: "weight" },
	weightMean: { avg: "weight" },
	lightest: { min: "weight" },
	heaviest: { max: "weight" },
	firstName: { min: "name" },
	lastName: { max: "name" },
	firstDay: { min: "day" },
	last: { max: "at" },
	names: { countDistinct: "name" },
	flags: { countDistinct: "flag" },
	weights: { countDistinct: "weight" },
} as const;

for (const [label, open] of Object.entries(stores)) {
	describe(`aggregate on ${label}`, () => {
		const ready = async () => {
			const store = await open();
			const table = drizzleTableOf(Sale, {
				dialect: store.dialect,
				// MariaDB groups by no longer text than 255 characters.
				...(store.dialect === "mysql"
					? {
							indexes: {
								byName: { where: ["name"] },
								byStatus: { where: ["status"] },
								byTenant: { where: ["tenant"] },
							},
						}
					: {}),
			});
			for (const statement of createStatementsOf(
				[table],
				(store.db as unknown as { dialect: DdlDialect }).dialect,
			))
				await store.run(statement);
			const provider = drizzleProvider({
				db: store.db,
				tables: { Sale: table },
			});
			return { store, provider, table };
		};

		it("gives what memory gives, on random entities (#663)", async () => {
			const { provider } = await ready();
			const [stored, memory] = [salesOf(provider), salesOf(inMemoryProvider())];
			const random = randomOf(663);
			for (let index = 0; index < 250; index++) {
				const sale = new Sale(saleOf(random, index));
				await stored.create(sale);
				await memory.create(sale);
				if (index % 11 === 0) {
					await stored.delete(sale);
					await memory.delete(sale);
				}
			}
			const periods = ["hour", "day", "week", "month", "year"] as const;
			const groups = [
				[],
				["status"],
				["flag", "name"],
				["weight"],
				["units", "status"],
				["at"],
				[{ currency: "price" }],
				...ZONES.flatMap((zone) =>
					periods.map((every) => [{ key: "at", every, zone }, "status"]),
				),
				...periods.slice(1).map((every) => [{ key: "day", every }]),
				[
					{ key: "at", every: "month", zone: ZONES[0] },
					{ key: "day", every: "week" },
				],
			];
			const wheres = [
				undefined,
				{ tenant: "t", total: { gte: 0 } },
				{ or: [{ units: { lt: 0 } }, { name: { in: ["a", "á"] } }] },
				{ status: { not: "open" }, name: undefined },
			];
			for (const by of groups) {
				for (const where of wheres) {
					for (const withDeleted of [false, true]) {
						const options = { by, where, withDeleted, give } as never;
						const [given, expected] = [
							await stored.aggregate(options),
							await memory.aggregate(options),
						];
						expect(given).toEqual(expected);
					}
				}
			}
			const money = {
				by: ["tenant", { currency: "price" }],
				give: {
					sum: { sum: "price" },
					avg: { avg: "price" },
					min: { min: "price" },
					max: { max: "price" },
				},
			} as const;
			const sums = await stored.aggregate(money);
			expect(sums).toEqual(await memory.aggregate(money));
			expect(sums).toHaveLength(6);
			const mixed = await stored
				.aggregate({ give: money.give })
				.catch((e) => e);
			expect(mixed).toBeInstanceOf(InvalidRepositoryQuery);
			expect(mixed.message).toContain("BRL and USD");
		});

		it("no sum overflows, and one past a safe integer is refused (#663)", async () => {
			const { provider } = await ready();
			const sales = salesOf(provider);
			const max = Number.MAX_SAFE_INTEGER;
			const sale = { tenant: "t", status: "open" } as const;
			for (const total of [max, max, max, -max, -max])
				await sales.create({ ...sale, total, units: total });
			expect(
				await sales.aggregate({
					give: { sum: { sum: "total" }, mean: { avg: "units" } },
				}),
			).toEqual([{ sum: max, mean: max / 5 }]);
			await sales.create({ ...sale, total: 1 });
			const past = await sales
				.aggregate({ give: { sum: { sum: "total" } } })
				.catch((error) => error);
			expect(past).toBeInstanceOf(InvalidRepositoryQuery);
		});

		it("groups past the limit are refused, and none of nothing (#663)", async () => {
			const { provider } = await ready();
			const sales = salesOf(provider);
			const options = { by: ["name"], give: { n: "count" } } as const;
			expect(await sales.aggregate(options)).toEqual([]);
			expect(await sales.aggregate({ give })).toEqual([
				{ n: 0, names: 0, flags: 0, weights: 0 },
			]);
			for (const name of ["a", "A", "b"])
				await sales.create({ tenant: "t", status: "open", total: 1, name });
			expect(await sales.aggregate({ ...options, maxGroups: 3 })).toHaveLength(
				3,
			);
			await expect(
				sales.aggregate({ ...options, maxGroups: 2 }),
			).rejects.toThrow("more than 2 groups");
		});

		it("reads the columns of a table of your own (#663)", async () => {
			const store = await open();
			class Visit extends entityOf(
				blueprintOf((ctx) => ({
					name: ctx.optional.string,
					n: ctx.optional.number,
					at: ctx.optional.dateTime,
				})),
				{ name: "Visit" },
			) {}
			const postgres = store.dialect === "postgres";
			const mysql = store.dialect === "mysql";
			if (mysql)
				await store.run(
					"CREATE TABLE visit (id varchar(255) COLLATE utf8mb4_0900_bin PRIMARY KEY, name varchar(255) COLLATE utf8mb4_general_ci, n double, at datetime(3), createdAt varchar(30), updatedAt varchar(30), deletedAt varchar(30))",
				);
			else
				await store.run(
					postgres
						? 'CREATE TABLE visit (id text PRIMARY KEY, name uuid, n numeric, at timestamptz, "createdAt" text, "updatedAt" text, "deletedAt" text)'
						: 'CREATE TABLE visit (id text PRIMARY KEY, name text COLLATE NOCASE, n real, at integer, "createdAt" text, "updatedAt" text, "deletedAt" text)',
				);
			const own = my.mysqlTable("visit", {
				id: my.varchar("id", { length: 255 }).primaryKey(),
				name: my.varchar("name", { length: 255 }),
				n: my.double("n"),
				at: my.datetime("at", { fsp: 3 }),
				createdAt: my.varchar("createdAt", { length: 30 }),
				updatedAt: my.varchar("updatedAt", { length: 30 }),
				deletedAt: my.varchar("deletedAt", { length: 30 }),
			});
			const table = mysql
				? own
				: postgres
					? pg.pgTable("visit", {
							id: pg.text("id").primaryKey(),
							name: pg.uuid("name"),
							n: pg.numeric("n", { mode: "number" }),
							at: pg.timestamp("at", { withTimezone: true }),
							createdAt: pg.text("createdAt"),
							updatedAt: pg.text("updatedAt"),
							deletedAt: pg.text("deletedAt"),
						})
					: lite.sqliteTable("visit", {
							id: lite.text("id").primaryKey(),
							name: lite.text("name"),
							n: lite.real("n"),
							at: lite.integer("at", { mode: "timestamp_ms" }),
							createdAt: lite.text("createdAt"),
							updatedAt: lite.text("updatedAt"),
							deletedAt: lite.text("deletedAt"),
						});
			const visits = (provider: IRepositoryProvider) =>
				repositoryOf({
					entity: Visit,
					actions: ["create", "aggregate"],
					provider,
				});
			const stored = visits(
				drizzleProvider({ db: store.db, tables: { Visit: table } }),
			);
			const memory = visits(inMemoryProvider());
			const names = postgres
				? [1, 2, 2].map((n) => `00000000-0000-4000-8000-00000000000${n}`)
				: ["a", "A", "A"];
			for (const [index, name] of names.entries()) {
				const visit = new Visit({
					name,
					n: 0.1 * (index + 1),
					at: `1969-12-31T23:59:5${index}.500Z`,
				});
				await stored.create(visit);
				await memory.create(visit);
			}
			for (const by of [
				[],
				["name"],
				["n"],
				["at"],
				[{ key: "at", every: "hour", zone: "Asia/Kathmandu" }],
				[{ key: "at", every: "year" }],
			]) {
				const options = {
					by,
					give: {
						sum: { sum: "n" },
						first: { min: "name" },
						last: { max: "at" },
						names: { countDistinct: "name" },
					},
				} as never;
				expect(await stored.aggregate(options)).toEqual(
					await memory.aggregate(options),
				);
			}
		});

		it("runs in a transaction (#663)", async () => {
			const { provider } = await ready();
			const context = {
				entity: Sale,
				name: "SaleRepository",
				unique: ["id"],
				env: {},
			} as never;
			await expect(
				provider.transaction?.(async (inside) => {
					const { id: _, ...sale } = new Sale(
						saleOf(randomOf(1), 1),
					).toJSON() as Record<string, unknown>;
					await inside.insert(context, { ...sale, id: "x" });
					const rows = await inside.aggregate?.(
						context,
						{ withDeleted: true, withExpired: true },
						{ by: [], give: [], limit: 2 },
					);
					expect(rows).toEqual([{ count: 1, by: [], give: [] }]);
					throw new Error("undone");
				}),
			).rejects.toThrow("undone");
		});
	});
}
