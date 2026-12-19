import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	Delivery,
	DeliveryIndexes,
	deliveryContract,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

// The case of the 1,000 deliveries makes thousands of statements.
setDefaultTimeout(60_000);

describe("on SQLite", () => {
	deliveryContract({ describe, it, expect }, () => {
		const sqlite = new Database(":memory:");
		sqlite.run(
			`CREATE TABLE delivery (id TEXT PRIMARY KEY, "createdAt" TEXT NOT NULL, "updatedAt" TEXT, "deletedAt" TEXT, version INTEGER NOT NULL, kind TEXT NOT NULL, queue TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, "dueAt" TEXT NOT NULL, attempts INTEGER NOT NULL, payload TEXT NOT NULL, key TEXT UNIQUE, next TEXT, "claimedBy" TEXT, "lastError" TEXT)`,
		);
		sqlite.run(
			`CREATE INDEX delivery_by_due ON delivery (queue, status, "dueAt")`,
		);
		return drizzleProvider({
			db: drizzleSqlite(sqlite),
			tables: {
				Delivery: drizzleTableOf(Delivery, {
					dialect: "sqlite",
					indexes: DeliveryIndexes,
				}),
			},
		});
	});
});

describe("on Postgres (PGlite)", () => {
	/** One instance serves every case; each gets a fresh table. */
	const client = new PGlite();
	let round = 0;
	// Without it the WASM runtime ends the process with a nonzero exit code.
	afterAll(() => client.close());

	deliveryContract({ describe, it, expect }, async () => {
		round += 1;
		const name = `delivery_${round}`;
		await client.exec(
			`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer NOT NULL, kind text NOT NULL, queue text NOT NULL, target text NOT NULL, status text NOT NULL, "dueAt" text NOT NULL, attempts integer NOT NULL, payload jsonb NOT NULL, key text UNIQUE, next text, "claimedBy" text, "lastError" text);
			CREATE INDEX ${name}_by_due ON ${name} (queue, status, "dueAt")`,
		);
		return drizzleProvider({
			db: drizzlePglite(client),
			tables: {
				Delivery: drizzleTableOf(Delivery, {
					dialect: "postgres",
					name,
					indexes: DeliveryIndexes,
				}),
			},
		});
	});
});
