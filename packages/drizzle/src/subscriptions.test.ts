import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
} from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

setDefaultTimeout(60_000);

class Payment extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.string, amount: ctx.integer })),
	{ onCreate: () => Paid },
) {}
const Paid: EventDefinition = eventOf("paid", Payment, async () => {});

class Receipt extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.string, paymentId: ctx.string })),
) {}

/** The receipts of each shop are kept apart, and the tenant of the operation comes from the event. */
const scope = { key: "shopId", context: "shopId" } as const;

function shopOn(provider: IRepositoryProvider) {
	const Payments = repositoryOf({
		entity: Payment,
		actions: ["create", "count"],
	});
	const Receipts = repositoryOf({
		entity: Receipt,
		actions: ["create", "findMany"],
		scope,
	});
	const Deliveries = deliveriesOf();
	class Pay extends useCaseOf({
		name: "Pay",
		blueprint: blueprintOf((ctx) => ({
			shopId: ctx.string,
			fail: ctx.optional.boolean,
		})),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		dependencies: { payments: Payments },
	}) {
		override async execute({ payments = this.dependencies.payments } = {}) {
			const { id } = await payments.create({
				shopId: this.input.shopId,
				amount: 10,
			});
			if (this.input.fail) throw new Error("no");
			return { id };
		}
	}
	class Issue extends useCaseOf({
		name: "Issue",
		blueprint: blueprintOf((ctx) => ({ paymentId: ctx.string })),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { receipts: Receipts },
	}) {
		override async execute({ receipts = this.dependencies.receipts } = {}) {
			const { id } = await receipts.create({
				shopId: this.context.shopId,
				paymentId: this.input.paymentId,
			});
			return { id };
		}
	}
	class Issued extends useCaseOf({
		name: "Issued",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ payments: ctx.list.string })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { receipts: Receipts },
	}) {
		override async execute({ receipts = this.dependencies.receipts } = {}) {
			const found = await receipts.findMany();
			return { payments: found.map(({ paymentId }) => paymentId) };
		}
	}
	const Cashier = commandOf({
		name: "Cashier",
		useCases: { pay: Pay },
		transaction: true,
	});
	const Desk = commandOf({
		name: "Desk",
		useCases: { issue: Issue, issued: Issued },
	});
	return applicationOf({
		name: "shop",
		provider,
		entities: { Payment, Receipt, Delivery },
		repositories: { Payments, Receipts, Deliveries },
		commands: { Cashier, Desk },
		delivery: { repository: Deliveries },
		subscriptions: {
			issueOnPaid: {
				on: "Payment.paid",
				run: "Desk.issue",
				input: { paymentId: "$event.id" },
				context: { shopId: "$event.shopId" },
			},
		},
	});
}

const tablesOf = (dialect: "sqlite" | "postgres", suffix = "") => ({
	Payment: drizzleTableOf(Payment, { dialect, name: `payment${suffix}` }),
	Receipt: drizzleTableOf(Receipt, {
		dialect,
		name: `receipt${suffix}`,
		scope: "shopId",
	}),
	Delivery: drizzleTableOf(Delivery, {
		dialect,
		name: `delivery${suffix}`,
		indexes: DeliveryIndexes,
	}),
});

const IDENTITY = `id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text`;

/** The tables of one case, with the payload in the type of `json`. */
const createOf = (json: string, suffix = "") => [
	`CREATE TABLE payment${suffix} (${IDENTITY}, "shopId" text NOT NULL, amount integer NOT NULL)`,
	`CREATE TABLE receipt${suffix} (${IDENTITY}, "shopId" text NOT NULL, "paymentId" text NOT NULL)`,
	`CREATE TABLE delivery${suffix} (${IDENTITY}, version integer NOT NULL, kind text NOT NULL, queue text NOT NULL, target text NOT NULL, status text NOT NULL, "dueAt" text NOT NULL, attempts integer NOT NULL, payload ${json} NOT NULL, key text UNIQUE, next text, "claimedBy" text, "lastError" text, trace text)`,
];

/** One instance serves every case; each gets fresh tables. */
const client = new PGlite();
let round = 0;
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());

const stores: Record<string, () => Promise<IRepositoryProvider>> = {
	"on SQLite": async () => {
		const sqlite = new Database(":memory:");
		for (const statement of createOf("text")) sqlite.run(statement);
		return drizzleProvider({
			db: drizzleSqlite(sqlite),
			tables: tablesOf("sqlite"),
		});
	},
	"on Postgres (PGlite)": async () => {
		round += 1;
		const suffix = `_${round}`;
		await client.exec(createOf("jsonb", suffix).join(";"));
		return drizzleProvider({
			db: drizzlePglite(client),
			tables: tablesOf("postgres", suffix),
		});
	},
};

for (const [name, store] of Object.entries(stores)) {
	describe(`subscriptions ${name}`, () => {
		test("an event runs the operation in the tenant it names (#202)", async () => {
			const App = shopOn(await store());
			const north = await App.commands.Cashier.run("pay", { shopId: "north" });
			const south = await App.commands.Cashier.run("pay", { shopId: "south" });
			const issued = (shopId: string) =>
				App.commands.Desk.run("issued", {}, { context: { shopId } });
			expect((await issued("north")).payments).toEqual([]);

			expect(await App.deliveries.drain()).toMatchObject({
				done: 2,
				failed: 0,
				dead: 0,
			});
			expect((await issued("north")).payments).toEqual([north.id]);
			expect((await issued("south")).payments).toEqual([south.id]);
			expect(await App.deliveries.drain()).toMatchObject({ done: 0 });
		});

		test("a call that fails leaves neither the change nor the delivery (#202)", async () => {
			const App = shopOn(await store());
			await expect(
				App.commands.Cashier.run("pay", { shopId: "north", fail: true }),
			).rejects.toThrow();
			expect(await App.repositories.Payments.count()).toBe(0);
			expect(
				await App.repositories.Deliveries.count({
					where: { queue: "default", status: "pending" },
				}),
			).toBe(0);
		});
	});
}
