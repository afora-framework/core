import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	memoryTracer,
	useCaseOf,
} from "@afora/core";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
	deliveryContract,
	TracedDelivery,
	tracedDeliveriesOf,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { recorded } from "../../../tests/support/record";
import { drizzleProvider, drizzleTableOf } from "./index";

// The case of the 1,000 deliveries makes thousands of statements.
setDefaultTimeout(60_000);

describe("on SQLite", () => {
	deliveryContract(recorded("sqlite", { describe, it, expect }), () => {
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

/** The columns of a table made for `Delivery`. */
const COLUMNS = `id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer NOT NULL, kind text NOT NULL, queue text NOT NULL, target text NOT NULL, status text NOT NULL, "dueAt" text NOT NULL, attempts integer NOT NULL, payload JSON_TYPE NOT NULL, key text UNIQUE, next text, "claimedBy" text, "lastError" text`;

/** Stores and runs one job over `provider`: whether its span links to anything. */
async function jobLinks(
	provider: ReturnType<typeof drizzleProvider>,
	kept: boolean,
) {
	const Empty = blueprintOf(() => ({}));
	class Send extends useCaseOf({
		name: "Send",
		blueprint: Empty,
		response: Empty,
	}) {
		override async execute() {
			return {};
		}
	}
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: Empty,
		response: Empty,
		steps: [{ enqueue: "send", input: {} }, { return: {} }],
	}) {}
	const trace = memoryTracer();
	const settings = { name: "mail", provider, trace, useCases: { Ask, Send } };
	const jobs = { send: { run: Send } };
	const Traced = tracedDeliveriesOf();
	const Plain = deliveriesOf();
	const App = kept
		? applicationOf({
				...settings,
				jobs,
				entities: { Delivery: TracedDelivery },
				repositories: { Traced },
				delivery: { repository: Traced },
			})
		: applicationOf({
				...settings,
				jobs,
				entities: { Delivery },
				repositories: { Plain },
				delivery: { repository: Plain },
			});
	await new App.useCases.Ask({}).execute();
	const { done } = await App.deliveries.drain();
	const delivery = trace.spans.find(({ name }) => name === "delivery job send");
	const from = trace.spans.find(({ id }) => id === delivery?.link);
	return { done, from: from?.name };
}

describe("the trace of a delivery", () => {
	const client = new PGlite();
	afterAll(() => client.close());

	/** `create` makes the table; `entity` is what is mapped to it. */
	const providers = {
		sqlite: async (create: string, entity: typeof Delivery) => {
			const sqlite = new Database(":memory:");
			sqlite.run(create.replace("JSON_TYPE", "text"));
			return drizzleProvider({
				db: drizzleSqlite(sqlite),
				tables: { Delivery: drizzleTableOf(entity, { dialect: "sqlite" }) },
			});
		},
		postgres: async (create: string, entity: typeof Delivery) => {
			await client.exec(
				`DROP TABLE IF EXISTS delivery; ${create.replace("JSON_TYPE", "jsonb")}`,
			);
			return drizzleProvider({
				db: drizzlePglite(client),
				tables: { Delivery: drizzleTableOf(entity, { dialect: "postgres" }) },
			});
		},
	};
	for (const [dialect, providerOf] of Object.entries(providers)) {
		it(`is kept in its column, on ${dialect} (#490)`, async () => {
			const provider = await providerOf(
				`CREATE TABLE delivery (${COLUMNS}, trace text)`,
				TracedDelivery as unknown as typeof Delivery,
			);
			expect(await jobLinks(provider, true)).toEqual({
				done: 1,
				from: "step send (enqueue)",
			});
		});

		it(`is not asked of a table without the column, on ${dialect} (#490)`, async () => {
			const provider = await providerOf(
				`CREATE TABLE delivery (${COLUMNS})`,
				Delivery,
			);
			expect(await jobLinks(provider, false)).toEqual({
				done: 1,
				from: undefined,
			});
		});
	}
});
