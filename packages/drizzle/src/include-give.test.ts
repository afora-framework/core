import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { blueprintOf, entityOf, repositoryOf, Serial } from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as pglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from ".";
import { createStatementsOf, type DdlDialect } from "./create-table";

/*
 * An include with `give` reads each sum back to its parent, whatever the
 * type of the id the database gives (#663): on SQLite, on PGlite, and on a
 * Postgres server when `AFORA_POSTGRES_URL` names one.
 */

setDefaultTimeout(60_000);

type Db = DrizzleProviderOptions["db"];
interface Store {
	readonly dialect: "sqlite" | "postgres";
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
	const schema = `afora_include_give_test_${process.pid}`;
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

const ids = { serial: { id: Serial }, uuid: {} };

describe.each(Object.entries(stores))("on %s", (_, open) => {
	it.each(Object.keys(ids) as (keyof typeof ids)[])(
		"gives each parent its own sum, with %s ids (#663)",
		async (kind) => {
			class Order extends entityOf(
				blueprintOf((ctx) => ({ name: ctx.string })),
				{ name: "Order", ...ids[kind] },
			) {}
			class Line extends entityOf(
				blueprintOf((ctx) => ({
					orderId: kind === "serial" ? ctx.integer : ctx.string,
					units: ctx.integer,
				})),
				{ name: "Line" },
			) {}
			const store = await open();
			const tables = {
				Order: drizzleTableOf(Order, { dialect: store.dialect }),
				Line: drizzleTableOf(Line, { dialect: store.dialect }),
			};
			for (const statement of createStatementsOf(
				Object.values(tables),
				(store.db as unknown as { dialect: DdlDialect }).dialect,
				store.dialect === "postgres",
			))
				await store.run(statement);
			const provider = drizzleProvider({ db: store.db, tables });
			const Orders = repositoryOf({
				entity: Order,
				provider,
				actions: ["create", "findMany"],
			});
			const Lines = repositoryOf({
				entity: Line,
				provider,
				actions: ["create", "aggregate"],
				parents: { orderId: { repository: Orders, onDelete: "cascade" } },
			});
			const first = await Orders.create({ name: "a" });
			const second = await Orders.create({ name: "b" });
			await Orders.create({ name: "c" });
			for (const [order, units] of [
				[first, 2],
				[first, 3],
				[second, 7],
			] as const)
				await Lines.create({ orderId: order.id as never, units });
			const found = await Orders.findMany(
				{ orderBy: [{ key: "name" }] },
				{
					include: {
						lines: {
							repository: Lines,
							give: { n: "count", units: { sum: "units" } },
						},
					},
				},
			);
			expect(found.map(({ lines }) => ({ ...lines }))).toEqual([
				{ n: 2, units: 5 },
				{ n: 1, units: 7 },
				{ n: 0 },
			]);
		},
	);
});
