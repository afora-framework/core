import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	enumOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
	wrapProvider,
} from "../..";
import { decimalOf, numberOf, plus, quotientOf, ZERO } from "./decimal";
import { periodOf, zoneOffsetsOf } from "./period";
import type { IRepositoryProvider } from "./types/repository.interface";

const Status = enumOf(["open", "paid"]);

class Order extends entityOf(
	blueprintOf((ctx) => ({
		status: Status,
		total: ctx.money({ currency: "BRL" }),
		price: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		units: ctx.optional.integer,
		weight: ctx.optional.number,
		note: ctx.optional.string,
		day: ctx.optional.date,
		at: ctx.optional.dateTime,
		secret: ctx.optional.string,
		tags: ctx.listOf(ctx.string),
	})),
	{ name: "Order", sensitive: ["secret"] },
) {}

const ordersOf = (provider: IRepositoryProvider = inMemoryProvider()) =>
	repositoryOf({
		entity: Order,
		actions: ["create", "delete", "aggregate", "count"],
		provider,
		deletion: "soft",
	});

const filled = async (
	rows: readonly Partial<ConstructorParameters<typeof Order>[0]>[],
) => {
	const orders = ordersOf();
	for (const row of rows) {
		await orders.create({ status: "paid", total: 0, tags: [], ...row });
	}
	return orders;
};

const refused = async (promise: Promise<unknown>): Promise<string> => {
	const error = await promise.then(
		() => undefined,
		(thrown) => thrown,
	);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return (error as { details: { reason: string } }).details.reason;
};

describe("aggregate", () => {
	test("counts, sums, and gives the smallest, the largest and the average by group (#663)", async () => {
		const orders = await filled([
			{ total: 100 },
			{ total: 250 },
			{ status: "open", total: 7, units: 2 },
		]);
		const rows = await orders.aggregate({
			by: ["status"],
			give: {
				orders: "count",
				revenue: { sum: "total" },
				smallest: { min: "total" },
				biggest: { max: "total" },
				mean: { avg: "total" },
				units: { sum: "units" },
			},
		});
		expect(rows).toEqual([
			{
				status: "open",
				orders: 1,
				revenue: 7,
				smallest: 7,
				biggest: 7,
				mean: 7,
				units: 2,
			},
			// No unit in the group: there is no sum of them.
			{
				status: "paid",
				orders: 2,
				revenue: 350,
				smallest: 100,
				biggest: 250,
				mean: 175,
			},
		]);
		// Typed from `by` and `give`.
		const [first] = rows;
		const status: "open" | "paid" | undefined = first?.status;
		const count: number | undefined = first?.orders;
		// @ts-expect-error a sum may be of no value
		const revenue: number = first?.revenue;
		expect([status, count, revenue]).toEqual(["open", 1, 7]);
	});

	test("of nothing gives one group without by, and none with it (#663)", async () => {
		const orders = await filled([]);
		const give = { n: "count", sum: { sum: "total" } } as const;
		expect(await orders.aggregate({ give })).toEqual([{ n: 0 }]);
		expect(await orders.aggregate({ by: ["status"], give })).toEqual([]);
		const none = { where: { note: undefined }, give } as const;
		expect(await orders.aggregate(none)).toEqual([{ n: 0 }]);
	});

	test("a missing value is a group of its own, and nothing to add up (#663)", async () => {
		const orders = await filled([
			{ note: "b", weight: 1 },
			{ weight: 4 },
			{ note: "" },
			{},
		]);
		expect(
			await orders.aggregate({
				by: ["note"],
				give: {
					n: "count",
					weight: { avg: "weight" },
					kinds: { countDistinct: "weight" },
				},
			}),
		).toEqual([
			{ n: 2, weight: 4, kinds: 1 },
			{ note: "", n: 1, kinds: 0 },
			{ note: "b", n: 1, weight: 1, kinds: 1 },
		]);
	});

	test("a sum of decimals is that of the decimals, not of their floats (#663)", async () => {
		const orders = await filled(
			[0.1, 0.2, 0.3, 1e21, -1e21, 5e-7].map((weight) => ({ weight })),
		);
		expect(
			await orders.aggregate({
				give: { sum: { sum: "weight" }, avg: { avg: "weight" } },
			}),
		).toEqual([{ sum: 0.6000005, avg: 0.6000005 / 6 }]);
	});

	test("a sum past what a number holds exactly is refused, and its average is not (#663)", async () => {
		const max = Number.MAX_SAFE_INTEGER;
		const orders = await filled([{ total: max }, { total: max }]);
		expect(
			await orders.aggregate({ give: { mean: { avg: "total" } } }),
		).toEqual([{ mean: max }]);
		expect(
			await refused(orders.aggregate({ give: { sum: { sum: "total" } } })),
		).toContain('"sum" cannot give the sum of "total"');
	});

	test("an average of money is a whole amount, a half away from zero (#663)", async () => {
		for (const [totals, mean] of [
			[[1, 2], 2],
			[[-1, -2], -2],
			[[1, 1, 2], 1],
			[[0, -0], 0],
		] as const) {
			const orders = await filled(totals.map((total) => ({ total })));
			const [row] = await orders.aggregate({
				give: { mean: { avg: "total" } },
			});
			expect(Object.is(row?.mean, mean)).toBe(true);
		}
		const units = await filled([{ units: 1 }, { units: 2 }]);
		expect(await units.aggregate({ give: { mean: { avg: "units" } } })).toEqual(
			[{ mean: 1.5 }],
		);
	});

	test("two currencies in one sum are refused, and one keeps its own (#663)", async () => {
		const brl = (amount: number) => ({
			price: { amount, currency: "BRL" as const },
		});
		const usd = { price: { amount: 5, currency: "USD" as const } };
		const orders = await filled([brl(10), brl(15), usd, {}]);
		for (const fn of ["sum", "avg", "min", "max"]) {
			const reason = await refused(
				orders.aggregate({ give: { it: { [fn]: "price" } } } as never),
			);
			expect(reason).toContain("BRL and USD, which do not add up");
		}
		const [none, inBrl, inUsd] = await orders.aggregate({
			by: [{ currency: "price" }],
			give: { n: "count", sum: { sum: "price" }, mean: { avg: "price" } },
		});
		expect(none as object).toEqual({ n: 1 });
		expect(inBrl).toEqual({
			currency: "BRL",
			n: 2,
			sum: { amount: 25, currency: "BRL" },
			mean: { amount: 13, currency: "BRL" },
		});
		expect(inUsd?.sum).toEqual({ amount: 5, currency: "USD" });
	});

	test("groups by period in a zone, across a change of daylight saving time (#663)", async () => {
		// New York goes from -04:00 to -05:00 on 2026-11-01 at 06:00Z.
		const orders = await filled(
			[
				"2026-11-01T03:59:59.999Z",
				"2026-11-01T04:00:00.000Z",
				"2026-11-01T05:30:00.000Z",
				"2026-11-01T06:30:00.000Z",
				"2026-11-02T04:59:59.999Z",
				"2026-11-02T05:00:00.000Z",
			].map((at) => ({ at })),
		);
		const by = async (every: "hour" | "day" | "week" | "month" | "year") =>
			(
				await orders.aggregate({
					by: [{ key: "at", every, zone: "America/New_York" }],
					give: { n: "count" },
				})
			).map(({ at, n }) => [at, n]);
		expect(await by("day")).toEqual([
			["2026-10-31", 1],
			["2026-11-01", 4],
			["2026-11-02", 1],
		]);
		expect(await by("hour")).toEqual([
			["2026-10-31T23:00:00-04:00", 1],
			["2026-11-01T00:00:00-04:00", 1],
			["2026-11-01T01:00:00-04:00", 1],
			["2026-11-01T01:00:00-05:00", 1],
			["2026-11-01T23:00:00-05:00", 1],
			["2026-11-02T00:00:00-05:00", 1],
		]);
		expect(await by("week")).toEqual([
			["2026-10-26", 5],
			["2026-11-02", 1],
		]);
		expect(await by("month")).toEqual([
			["2026-10", 1],
			["2026-11", 5],
		]);
		expect(await by("year")).toEqual([["2026", 6]]);
	});

	test("more groups than maxGroups are refused, never cut (#663)", async () => {
		const orders = await filled([{ note: "a" }, { note: "b" }, { note: "c" }]);
		const options = { by: ["note"], give: { n: "count" } } as const;
		expect(await orders.aggregate({ ...options, maxGroups: 3 })).toHaveLength(
			3,
		);
		expect(
			await refused(orders.aggregate({ ...options, maxGroups: 2 })),
		).toContain("more than 2 groups");
		for (const maxGroups of [0, 1.5, 10_001]) {
			await refused(orders.aggregate({ ...options, maxGroups }));
		}
	});

	test("what cannot be grouped or added up is refused by name (#663)", async () => {
		const orders = await filled([]);
		const n = { n: "count" };
		for (const [options, reason] of [
			[undefined, "takes { where, by, give }"],
			[{ give: {} }, '"give" must be an object of 1'],
			[{ give: n, limit: 1 }, 'takes no "limit"'],
			[{ give: n, by: "status" }, '"by" must be a list'],
			[{ give: n, by: ["nope"] }, "not a key of Order"],
			[{ give: n, by: ["secret"] }, "sensitive"],
			[{ give: n, by: ["tags"] }, "does not hold a"],
			[{ give: n, by: ["price"] }, '{ currency: "price" }'],
			[{ give: n, by: [{ currency: "total" }] }, "no amount with its currency"],
			[{ give: n, by: ["status", "status"] }, 'gives "status" twice'],
			[{ give: { status: "count" }, by: ["status"] }, 'gives "status" twice'],
			[{ give: n, by: [{ key: "at" }] }, "A group of"],
			[
				{ give: n, by: [{ key: "at", every: "minute" }] },
				"must be one of hour",
			],
			[{ give: n, by: [{ key: "note", every: "day" }] }, "holds no date"],
			[
				{ give: n, by: [{ key: "at", every: "day", zone: "Mars/Base" }] },
				"must be the name of a time zone",
			],
			[
				{ give: n, by: [{ key: "day", every: "day", zone: "UTC" }] },
				'takes no "zone"',
			],
			[{ give: n, by: [{ key: "day", every: "hour" }] }, 'takes no "hour"'],
			[{ give: { x: { sum: "note" } } }, "holds no number"],
			[{ give: { x: { min: "status" } } }, "no value with an order"],
			[{ give: { x: { max: "secret" } } }, "sensitive"],
			[{ give: { x: { countDistinct: "secret" } } }, "sensitive"],
			[{ give: { x: { countDistinct: "price" } } }, "no scalar"],
			[{ give: { x: { median: "total" } } }, "{ sum: key }"],
			[{ give: { x: { sum: "total", avg: "total" } } }, "{ sum: key }"],
			[{ give: { "a-b": "count" } }, "must be an identifier"],
			[{ give: JSON.parse('{"__proto__":"count"}') }, "must be an identifier"],
			[{ give: n, where: { nope: 1 } }, "nope"],
		] as const) {
			expect(await refused(orders.aggregate(options as never))).toContain(
				reason,
			);
		}
	});

	test("a deleted or expired entity, or one of another tenant, never counts (#663)", async () => {
		const orders = await filled([{ total: 1 }, { total: 2 }]);
		const gone = await orders.create({ status: "paid", total: 40, tags: [] });
		await orders.delete(gone);
		const give = { n: "count", sum: { sum: "total" } } as const;
		expect(await orders.aggregate({ give })).toEqual([{ n: 2, sum: 3 }]);
		expect(await orders.aggregate({ withDeleted: true, give })).toEqual([
			{ n: 3, sum: 43 },
		]);

		class Visit extends entityOf(
			blueprintOf((ctx) => ({
				team: ctx.string,
				n: ctx.integer,
				until: ctx.optional.dateTime,
			})),
			{ name: "Visit", expires: { at: "until" } },
		) {}
		const provider = inMemoryProvider();
		const every = repositoryOf({
			entity: Visit,
			actions: ["create"],
			provider,
		});
		await every.create({ team: "a", n: 1 });
		await every.create({ team: "a", n: 10, until: "2020-01-01T00:00:00.000Z" });
		await every.create({ team: "b", n: 100 });
		const Visits = repositoryOf({
			entity: Visit,
			actions: ["aggregate"],
			provider,
			scope: { key: "team", context: "teamId" },
		});
		class Report extends useCaseOf({
			name: "Report",
			blueprint: blueprintOf((ctx) => ({ team: ctx.optional.string })),
			context: blueprintOf((ctx) => ({ teamId: ctx.string })),
			response: blueprintOf((ctx) => ({ n: ctx.integer, sum: ctx.integer })),
			dependencies: { visits: Visits },
		}) {
			override async execute() {
				const [row] = await this.dependencies.visits.aggregate({
					where: { team: this.input.team ?? this.context.teamId },
					give: { n: "count", sum: { sum: "n" } },
				});
				return { n: row?.n ?? 0, sum: row?.sum ?? 0 };
			}
		}
		const run = (input: object) =>
			(Report as Any).run(input, { context: { teamId: "a" } });
		expect(await run({})).toMatchObject({ n: 1, sum: 1 });
		expect(await run({ team: "b" })).toMatchObject({ n: 0, sum: 0 });
	});

	test("takes the whole grammar of where, and the scan policy (#663)", async () => {
		const orders = await filled([
			{ total: 1, note: "a" },
			{ total: 5, note: "b" },
			{ total: 9, status: "open" },
		]);
		const [row] = await orders.aggregate({
			where: {
				total: { gte: 2 },
				or: [{ note: { startsWith: "b", exact: true } }, { status: "open" }],
			},
			give: { sum: { sum: "total" } },
		});
		expect(row?.sum).toBe(14);
		const Strict = repositoryOf({
			entity: Order,
			actions: ["aggregate"],
			scans: "reject",
			provider: inMemoryProvider(),
		});
		expect(
			await refused(Strict.aggregate({ by: ["status"], give: { n: "count" } })),
		).toContain("would read every row");
	});

	test("a provider that adds up nothing is refused when it is declared (#663)", async () => {
		const { aggregate: _, ...rest } = inMemoryProvider() as Any;
		const without = {
			...rest,
			capabilities: { ...rest.capabilities, aggregates: false },
		};
		expect(() => ordersOf(without)).toThrow(InvalidRepositoryDeclaration);
		const seen: string[] = [];
		const wrapped = wrapProvider(inMemoryProvider(), {
			around({ operation }, next) {
				seen.push(operation);
				return next();
			},
		});
		await ordersOf(wrapped).aggregate({ give: { n: "count" } });
		expect(seen).toEqual(["aggregate"]);
	});
});

test("the offsets of a zone are those of the runtime at any time (#663)", () => {
	for (const zone of [
		"America/Sao_Paulo",
		"America/New_York",
		"Africa/Casablanca",
		"Australia/Lord_Howe",
		"Asia/Kathmandu",
	]) {
		const format = new Intl.DateTimeFormat("en-CA", {
			timeZone: zone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		});
		const offsets = zoneOffsetsOf(zone);
		for (let index = 0; index < 400; index++) {
			const at = new Date(
				Date.UTC(1930, 0, 1) + Math.floor((index + 0.37) * 1.3e10),
			);
			expect(periodOf(at, "day", offsets)).toBe(format.format(at));
		}
	}
	expect(zoneOffsetsOf("Nowhere/None")).toBeUndefined();
});

test("a decimal adds up whole, and its quotient is the nearest number (#663)", () => {
	const sum = ["0.1", "1e-7", "-2.50", "1e+3"]
		.map((text) => decimalOf(text) ?? ZERO)
		.reduce(plus, ZERO);
	expect(numberOf(sum)).toBe(997.6000001);
	expect(quotientOf(decimalOf("1") ?? ZERO, 3)).toBe(1 / 3);
	expect(quotientOf(decimalOf("-10") ?? ZERO, 4)).toBe(-2.5);
	expect(decimalOf("NaN")).toBeUndefined();
});

// biome-ignore lint/suspicious/noExplicitAny: loose access to what a test makes
type Any = any;
