import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import { applicationOf } from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle as drizzleBunSql } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

// biome-ignore lint/suspicious/noExplicitAny: tables and reports of either dialect
type Any = any;

setDefaultTimeout(60_000);

const client = new PGlite();
afterAll(() => client.close());

/** A Postgres server, when one is given, in the place of PGlite. */
const server = process.env.AFORA_POSTGRES_URL;
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
	for (const close of closers.reverse()) await close();
});
let made = 0;

/** The `drizzle` of an empty Postgres database of its own, and how to run DDL. */
async function postgres() {
	if (server === undefined) {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		return {
			db: drizzlePglite(client),
			run: async (statement: string) => void (await client.exec(statement)),
		};
	}
	const name = `delivery_trace_${process.pid}_${++made}`;
	const admin = new SQL(server, { max: 1 });
	await admin.unsafe(`CREATE DATABASE ${name}`);
	const url = new URL(server);
	url.pathname = `/${name}`;
	const connection = new SQL(url.href, { max: 2 });
	closers.push(async () => {
		await connection.close();
		await admin.unsafe(`DROP DATABASE ${name}`);
		await admin.close();
	});
	return {
		db: drizzleBunSql({ client: connection }),
		run: async (statement: string) => void (await connection.unsafe(statement)),
	};
}

/** The statements beta 7 made the table of its deliveries with. */
async function beta7Ddl(dialect: "sqlite" | "postgres"): Promise<string[]> {
	const { ddl } = await Bun.file(
		join(
			import.meta.dirname,
			`../../../tests/stored/fixtures/27.2.0-beta.7/work-${dialect}.json`,
		),
	).json();
	return (ddl as string[]).filter((statement) =>
		/w_deliveries/.test(statement),
	);
}

const open = {
	async sqlite() {
		const sqlite = new Database(":memory:");
		for (const statement of await beta7Ddl("sqlite")) sqlite.run(statement);
		return drizzleSqlite(sqlite);
	},
	async postgres() {
		const { db, run } = await postgres();
		for (const statement of await beta7Ddl("postgres")) await run(statement);
		return db;
	},
};

function declare(db: Any, dialect: "sqlite" | "postgres", migrations: boolean) {
	const Deliveries = deliveriesOf();
	return applicationOf({
		name: "Traced",
		provider: drizzleProvider({
			db,
			tables: {
				Delivery: drizzleTableOf(Delivery, {
					dialect,
					name: "w_deliveries",
					indexes: DeliveryIndexes,
				}),
			} as Any,
			...(migrations ? { migrations: "apply" as const } : {}),
		}),
		entities: { Delivery },
		repositories: { Deliveries },
		delivery: { repository: Deliveries },
	});
}

/** The lock of the application of beta 7: that of today without `trace`. */
function beta7Lock(app: { describe(): Any }) {
	const lock = structuredClone(schemaLockOf(app.describe())) as Any;
	delete lock.entities.Delivery.fields.trace;
	return lock;
}

const row = {
	kind: "job",
	queue: "default",
	target: "receipt",
	status: "pending",
	dueAt: "2026-12-29T00:00:00.000Z",
	attempts: 0,
	payload: {},
	trace: "span-1",
} as const;

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`the trace column on ${dialect}`, () => {
		for (const withLock of [false, true]) {
			it(`a table of Delivery made before trace takes rows after migrate ${withLock ? "with" : "without"} a lock (#670)`, async () => {
				const db = await open[dialect]();
				const app = declare(db, dialect, true);
				await app.migrate({
					mode: "apply",
					...(withLock ? { lock: beta7Lock(app) } : {}),
				});
				const deliveries = app.repositories.Deliveries as Any;
				const stored = await deliveries.create({ ...row });
				expect((await deliveries.findById(stored.id)).trace).toBe("span-1");
				// A second run finds nothing to add.
				await app.migrate({ mode: "apply" });
			});
		}

		it("two migrates at once add the column once, and both go on (#670)", async () => {
			const db = await open[dialect]();
			const apps = [declare(db, dialect, true), declare(db, dialect, true)];
			await Promise.all(apps.map((app) => app.migrate({ mode: "apply" })));
			const deliveries = apps[1]?.repositories.Deliveries as Any;
			const stored = await deliveries.create({ ...row });
			expect((await deliveries.findById(stored.id)).trace).toBe("span-1");
		});

		for (const migrations of [false, true]) {
			it(`check before apply reports the missing column, ${migrations ? "with" : "without"} migrations (#670)`, async () => {
				const app = declare(await open[dialect](), dialect, migrations);
				const report = (await app.migrate({ mode: "check" })) as Any;
				expect(report.entities.Delivery.scanned).toBe(0);
				expect(report.entities.Delivery.notes).toEqual([
					expect.stringContaining('has no column "trace"'),
				]);
			});
		}

		it("without the column the write fails and nothing is stored (#670)", async () => {
			const db = await open[dialect]();
			const app = declare(db, dialect, false);
			const deliveries = app.repositories.Deliveries as Any;
			await expect(deliveries.create({ ...row })).rejects.toThrow();
			const count = sql`SELECT COUNT(*) AS "n" FROM "w_deliveries"`;
			const found =
				dialect === "sqlite"
					? (db as Any).all(count)
					: await (db as Any).execute(count);
			expect(Number((found.rows ?? found)[0].n)).toBe(0);
		});
	});
}
