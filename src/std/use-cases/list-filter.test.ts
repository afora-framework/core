import { describe, expect, expectTypeOf, test } from "bun:test";
import { statusOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";
import { spyProvider } from "../../testing";

class Invoice extends entityOf(
	blueprintOf((ctx) => ({
		shop: ctx.string,
		status: ctx.enumOf(["open", "paid"]),
		total: ctx.integer.with({ min: 1, max: 1000 }),
		weight: ctx.optional.number,
		note: ctx.optional.string,
		due: ctx.optional.date,
		sentAt: ctx.optional.dateTime,
		secret: ctx.optional.string,
		limit: ctx.optional.integer,
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
	})),
	{ sensitive: ["secret"], plugins: (ctx) => [ctx.ownable] },
) {}

const ana = "0190a6a0-0000-7000-8000-00000000000a";
const bob = "0190a6a0-0000-7000-8000-00000000000b";

const invoicesOf = (provider = inMemoryProvider()) =>
	repositoryOf({
		entity: Invoice,
		provider,
		actions: ["findPage", "create"],
	});

const FILTER = [
	"status",
	{ key: "total", range: true },
	{ key: "sentAt", range: true },
	{ key: "due", range: true },
	{ key: "weight", range: true },
	{ key: "note", range: true },
] as const;

async function shopOf(provider = inMemoryProvider()) {
	const Invoices = invoicesOf(provider);
	for (const [shop, status, total, sentAt, ownerId] of [
		["s1", "open", 5, "2027-01-01T00:00:00.000Z", ana],
		["s1", "paid", 10, "2027-01-02T00:00:00.000Z", ana],
		["s1", "paid", 20, undefined, ana],
		["s1", "paid", 15, undefined, bob],
		["s2", "paid", 10, undefined, ana],
	] as const) {
		await Invoices.create({ shop, status, total, sentAt, ownerId });
	}
	return {
		Invoices,
		Shop: commandOf({
			name: "Shop",
			useCases: (ctx) => ({
				all: ctx.list(Invoices, {
					filter: FILTER,
					orderBy: [{ key: "total" }],
				}),
				mine: ctx.list(Invoices, {
					name: "Mine",
					owner: { context: "userId" },
					where: ["shop"],
					filter: FILTER,
					orderBy: [{ key: "total" }],
				}),
			}),
		}),
	};
}

describe("list with filter", () => {
	test("each filter is optional, and one left out asks nothing (#659)", async () => {
		const { Shop } = await shopOf();
		const totals = async (input: Parameters<typeof Shop.run<"all">>[1]) =>
			(await Shop.run("all", input)).items.map(({ total }) => total);
		expect(await totals({})).toEqual([5, 10, 10, 15, 20]);
		expect(await totals({ status: "open" })).toEqual([5]);
		expect(await totals({ "total.gte": 10, "total.lt": 20 })).toEqual([
			10, 10, 15,
		]);
		expect(await totals({ "total.gt": 10, status: "paid" })).toEqual([15, 20]);
		expect(await totals({ "sentAt.gt": "2027-01-01T00:00:00Z" })).toEqual([10]);
		expect(await totals({ "due.lte": "2027-01-01" })).toEqual([]);
		// A bound is not held to the min and max of the key.
		expect(await totals({ "total.gte": 0, "total.lte": 5000 })).toHaveLength(5);
		const page = await Shop.run("all", { "total.gte": 10, limit: 1 });
		expect([page.items.length, page.total]).toEqual([1, 4]);
	});

	test("where and owner hold whatever the filters say (#659)", async () => {
		const { Shop } = await shopOf();
		const caller = { context: { userId: ana } };
		const mine = await Shop.run("mine", { shop: "s1", "total.gte": 1 }, caller);
		expect(mine.items.map(({ total }) => total)).toEqual([5, 10, 20]);
		await expect(
			Shop.run("mine", { shop: "s1", ownerId: bob } as never, caller),
		).rejects.toThrow();
		await expect(Shop.run("mine", {} as never, caller)).rejects.toThrow();
	});

	test("an input it does not declare, or of another type, never reaches the query (#659)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const { Shop } = await shopOf(spy);
		spy.reset();
		for (const input of [
			{ "shop.gte": "a" },
			{ "status.gte": "a" },
			{ total: 10 },
			{ total: { gte: 10 } },
			{ "total.gte": "ten" },
			{ "total.gte": 1.5 },
			{ "sentAt.lt": "2027-01-01" },
			{ "due.lt": "2027-01-01T00:00:00Z" },
			{ status: "none" },
			{ status: { gt: "a" } },
		]) {
			await expect(Shop.run("all", input as never)).rejects.toThrow();
		}
		expect(spy.calls("Invoice")).toEqual([]);
	});

	test("an end no query takes is invalid input that names it", async () => {
		const spy = spyProvider(inMemoryProvider());
		const { Shop } = await shopOf(spy);
		spy.reset();
		const caller = { context: { userId: ana } };
		for (const [input, named] of [
			[{ "total.gte": 1, "total.gt": 1 }, "total.gt"],
			[{ "total.lte": 1, "total.lt": 1, "total.gte": 0 }, "total.lt"],
			[{ "sentAt.lt": "2016-12-31T23:59:60Z" }, "sentAt.lt"],
			[{ shop: "s1", "sentAt.gte": "2016-12-31T23:59:60Z" }, "sentAt.gte"],
			[{ shop: "s\0" }, "shop"],
			[{ "note.gte": "s\0" }, "note.gte"],
		] as const) {
			const error = await Shop.run(
				"shop" in input ? "mine" : "all",
				input as never,
				caller as never,
			).catch((thrown) => thrown);
			let raised = error;
			while (raised.details === undefined) raised = raised.cause;
			expect([error.name, raised.details.issues[0].path]).toEqual([
				"InvalidUseCaseInput",
				[named],
			]);
			expect(statusOf(error)).toBe(400);
		}
		expect(spy.calls("Invoice")).toEqual([]);
	});

	test("the input is typed by the filters (#659)", async () => {
		const { Shop } = await shopOf();
		type Input = Parameters<typeof Shop.run<"all">>[1];
		expectTypeOf<{
			status: "open";
			"total.gte": number;
			"sentAt.lt": string;
		}>().toExtend<Input>();
		expectTypeOf<keyof Input & string>().toEqualTypeOf<
			| "limit"
			| "offset"
			| "status"
			| `${"total" | "sentAt" | "due" | "weight" | "note"}.${"gt" | "gte" | "lt" | "lte"}`
		>();
		// @ts-expect-error a number
		await Shop.run("all", { "total.gte": "1" }).catch(() => undefined);
		// @ts-expect-error one of the values of the key
		await Shop.run("all", { status: "none" }).catch(() => undefined);
	});

	test("describe() gives the option (#659)", async () => {
		const { Shop, Invoices } = await shopOf();
		const App = applicationOf({
			name: "shop",
			entities: { Invoice },
			repositories: { Invoices },
			commands: { Shop },
		});
		expect(App.describe().useCases.Mine?.generic?.options).toMatchObject({
			filter: FILTER,
		});
	});

	test("refuses, at declaration, what it cannot filter by (#659)", () => {
		const Invoices = invoicesOf();
		const reason = (options: object): string => {
			try {
				StdUseCases.context.list(Invoices, options as never);
			} catch (error) {
				const thrown = error as { name: string; message: string };
				if (thrown.name === "UseCaseUnavailable") return thrown.message;
				throw error;
			}
			throw new Error("Expected UseCaseUnavailable.");
		};
		for (const [options, expected] of [
			[{ filter: "status" }, "list of keys"],
			[{ filter: [{ key: "total" }] }, "list of keys"],
			[{ filter: [{ key: "total", range: false }] }, "list of keys"],
			[{ filter: ["nope"] }, "nope"],
			[{ filter: ["secret"] }, "not sensitive"],
			[{ filter: [{ key: "secret", range: true }] }, "not sensitive"],
			[{ filter: ["tags"] }, "scalar"],
			[{ filter: [{ key: "status", range: true }] }, "no order"],
			[{ filter: ["total", { key: "total", range: true }] }, "twice"],
			[{ filter: ["shop"], where: ["shop"] }, "in where"],
			[{ filter: ["ownerId"], owner: { context: "userId" } }, "owner key"],
			[{ filter: ["limit"] }, "input of the page"],
		] as const) {
			expect(reason(options)).toContain(expected);
		}
	});

	test("refuses the key of the scope of the repository (#659)", () => {
		const Scoped = repositoryOf({
			entity: Invoice,
			actions: ["findPage"],
			scope: { key: "shop", context: "shop" },
		});
		expect(() =>
			StdUseCases.context.list(Scoped, {
				filter: [{ key: "shop", range: true }],
			}),
		).toThrow("key of the scope");
	});
});
