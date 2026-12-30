import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	IdempotencyContractOrder,
	IdempotencyKey,
	idempotencyContract,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { recorded } from "../../../tests/support/record";
import { drizzleProvider, drizzleTableOf } from "./index";

const keys = (name: string) =>
	`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer NOT NULL, operation text NOT NULL, fingerprint text NOT NULL, status text NOT NULL, "claimedBy" text NOT NULL, "leaseUntil" text NOT NULL, "keptUntil" text NOT NULL, "httpStatus" integer, answer text)`;
const orders = (name: string) =>
	`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, item text NOT NULL, pin text NOT NULL)`;

describe("on SQLite", () => {
	idempotencyContract(recorded("sqlite", { describe, it, expect }), () => {
		const sqlite = new Database(":memory:");
		sqlite.run(keys("idempotency_key"));
		sqlite.run(orders("orders"));
		return drizzleProvider({
			db: drizzleSqlite(sqlite),
			tables: {
				IdempotencyKey: drizzleTableOf(IdempotencyKey, { dialect: "sqlite" }),
				IdempotencyContractOrder: drizzleTableOf(IdempotencyContractOrder, {
					dialect: "sqlite",
					name: "orders",
				}),
			},
		});
	});
});

describe("on Postgres (PGlite)", () => {
	/** One instance serves every case; each gets fresh tables. */
	const client = new PGlite();
	let round = 0;
	// Without it the WASM runtime ends the process with a nonzero exit code.
	afterAll(() => client.close());

	idempotencyContract({ describe, it, expect }, async () => {
		round += 1;
		await client.exec(
			`${keys(`keys_${round}`)}; ${orders(`orders_${round}`)};`,
		);
		return drizzleProvider({
			db: drizzlePglite(client),
			tables: {
				IdempotencyKey: drizzleTableOf(IdempotencyKey, {
					dialect: "postgres",
					name: `keys_${round}`,
				}),
				IdempotencyContractOrder: drizzleTableOf(IdempotencyContractOrder, {
					dialect: "postgres",
					name: `orders_${round}`,
				}),
			},
		});
	});
});
