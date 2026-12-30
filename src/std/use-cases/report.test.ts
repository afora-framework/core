import { afterEach, describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest, sinkOf } from "../../adapters";
import { clientOf, handlerTransport } from "../../client";
import {
	blueprintOf,
	commandOf,
	contractOf,
	entityOf,
	enumOf,
	InvalidRepositoryQuery,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	resetApplication,
	toOpenAPI,
	UseCaseUnavailable,
	useCaseOf,
} from "../../index";
import { StdUseCases } from ".";

const { context: ctx } = StdUseCases;

afterEach(() => resetApplication());

const Status = enumOf(["open", "paid"]);

class Order extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		ownerId: ctx.id,
		status: Status,
		total: ctx.money({ currency: ["BRL", "USD"] }),
		at: ctx.dateTime,
		endsAt: ctx.optional.dateTime,
		secret: ctx.string,
		pin: ctx.integer,
		note: ctx.optional.string,
	})),
	{ name: "Order", sensitive: ["secret", "pin"], expires: { at: "endsAt" } },
) {}

/** The repository of the reports, and one of every tenant over the same rows, to seed it. */
function ordersOf() {
	const provider = inMemoryProvider();
	const settings = { entity: Order, provider, deletion: "soft" } as const;
	return {
		provider,
		Orders: repositoryOf({
			...settings,
			actions: ["create", "delete", "aggregate", "findPage"],
			scope: { key: "projectId", context: "projectId" },
		}),
		All: repositoryOf({ ...settings, actions: ["create", "delete"] }),
	};
}

const ANA = "01890000-0000-7000-8000-000000000001";
const EVA = "01890000-0000-7000-8000-000000000002";

const owner = { context: "userId" };
const caller = (userId = ANA, projectId = "a") => ({
	context: { userId, projectId },
});

const give = {
	orders: "count",
	revenue: { sum: "total" },
} as const;

const brl = (amount: number) => ({ amount, currency: "BRL" as const });

/** Orders of Ana and of Eva in the project `a`, one of Ana in `b`, one deleted and one expired. */
/** Stores one order of `row`, of the project `a` and of Ana unless it says otherwise. */
function add(
	All: ReturnType<typeof ordersOf>["All"],
	row: {
		readonly total: number;
		readonly currency?: "BRL" | "USD";
		readonly ownerId?: string;
		readonly status?: "open" | "paid";
		readonly at?: string;
		readonly endsAt?: string;
		readonly note?: string;
	},
	projectId = "a",
) {
	return All.create({
		projectId,
		ownerId: row.ownerId ?? ANA,
		status: row.status ?? "paid",
		total: { amount: row.total, currency: row.currency ?? "BRL" },
		at: row.at ?? "2027-03-10T12:00:00Z",
		secret: "s",
		pin: 1234,
		...(row.endsAt === undefined ? {} : { endsAt: row.endsAt }),
		...(row.note === undefined ? {} : { note: row.note }),
	});
}

async function seeded() {
	const { Orders, All } = ordersOf();
	await add(All, { total: 100 });
	await add(All, { total: 250, at: "2027-04-02T12:00:00Z" });
	await add(All, { total: 40, status: "open", note: "mine" });
	await add(All, { total: 1000, ownerId: EVA, note: "eva" });
	await add(All, { total: 5000 }, "b");
	const gone = await add(All, { total: 700 });
	await All.delete(gone.id);
	await add(All, { total: 900, endsAt: "2020-01-01T00:00:00Z" });
	return Orders;
}

describe("report", () => {
	test("report answers by group and period (#663)", async () => {
		const Report = ctx.report(await seeded(), {
			owner,
			by: ["status", { key: "at", every: "month" }],
			give,
		});
		expect(Object.keys(Report.blueprint.properties)).toEqual([]);
		expect(Report.name).toBe("ReportOrder");
		const { items } = await Report.run({}, caller());
		const first: { status: "open" | "paid"; at: string; orders: number } =
			items[0] as (typeof items)[number];
		expect(first.orders).toBe(1);
		expect(items).toEqual([
			{ status: "open", at: "2027-03", orders: 1, revenue: brl(40) },
			{ status: "paid", at: "2027-03", orders: 1, revenue: brl(100) },
			{ status: "paid", at: "2027-04", orders: 1, revenue: brl(250) },
		]);
	});

	test("without by there is one item, also of no entity (#663)", async () => {
		const Report = ctx.report(await seeded(), { owner, give });
		expect((await Report.run({}, caller())).items).toEqual([
			{ orders: 3, revenue: brl(390) },
		]);
		expect((await Report.run({}, caller(ANA, "none"))).items).toEqual([
			{ orders: 0 },
		]);
		const Grouped = ctx.report(await seeded(), {
			owner,
			by: ["status"],
			give,
		});
		expect((await Grouped.run({}, caller(ANA, "none"))).items).toEqual([]);
	});

	test("where and filter are of the input, and by is not (#663)", async () => {
		const Report = ctx.report(await seeded(), {
			owner,
			where: ["status"],
			filter: [{ key: "at", range: true }],
			give,
		});
		expect(Object.keys(Report.blueprint.properties)).toEqual([
			"status",
			"at.gt",
			"at.gte",
			"at.lt",
			"at.lte",
		]);
		const { items } = await Report.run(
			{ status: "paid", "at.gte": "2027-04-01T00:00:00Z" },
			caller(),
		);
		expect(items).toEqual([{ orders: 1, revenue: brl(250) }]);
		// by and give are the declaration's: the input takes neither.
		await expect(
			Report.run(
				{
					status: "open",
					by: ["secret"],
					give: { s: { max: "pin" } },
				} as never,
				caller(),
			),
		).rejects.toThrow('"by" is not declared');
	});

	test("report keeps access.secondFactor for the outputs to ask (#663)", async () => {
		const Report = ctx.report(await seeded(), {
			owner,
			give,
			access: { secondFactor: true },
		});
		expect(Report.access).toEqual({ secondFactor: true });
	});

	test("OpenAPI and the client describe the answer of report (#663)", async () => {
		const { All, provider } = ordersOf();
		const Report = ctx.report(
			repositoryOf({ entity: Order, provider, actions: ["aggregate"] }),
			{
				by: ["status"],
				give,
				route: { method: "get", path: "/orders/report" },
			},
		);
		await add(All, { total: 40, status: "open" });
		await add(All, { total: 100 });
		const schema = toOpenAPI(Report.response as never) as unknown as {
			readonly properties: {
				readonly items: {
					readonly type: string;
					readonly items: {
						readonly properties: Record<string, unknown>;
						readonly required: readonly string[];
					};
				};
			};
		};
		expect(schema.properties.items.type).toBe("array");
		const row = schema.properties.items.items;
		expect(Object.keys(row.properties)).toEqual([
			"status",
			"orders",
			"revenue",
		]);
		expect(row.required).toEqual(["status", "orders", "revenue"]);
		expect(row.properties.orders).toMatchObject({ type: "integer" });
		expect(row.properties.revenue).toMatchObject({
			type: "object",
			properties: {
				amount: { type: "integer" },
				currency: { type: "string" },
			},
		});

		const Contract = contractOf({
			name: "ReportOrder",
			blueprint: Report.blueprint,
			response: Report.response,
			route: { method: "get", path: "/orders/report" },
		});
		const Api = outputOf({
			name: "Api",
			commands: [commandOf({ name: "Shop", useCases: { report: Report } })],
			pipe: [
				sinkOf({
					name: "table",
					build: (operations, _, context) =>
						compileRoutes(operations, {}, context, { source: "table" }),
				})(),
			],
		});
		const table = Api.build();
		const route = table.routes.find((one) => one.path === "/orders/report");
		const transport = handlerTransport({
			async fetch(): Promise<Response> {
				const sent = await route?.handle({
					param: () => undefined,
					query: () => ({}),
					header: () => undefined,
					text: () => "",
				} as unknown as HttpRequest);
				return new Response(sent?.body as string, {
					status: sent?.status,
					headers: sent?.headers,
				});
			},
		});
		const api = clientOf({ Contract }, { transport });
		const answer = await api.Contract({});
		const revenue: { amount: number; currency: string } | undefined =
			answer.items[0]?.revenue;
		expect(answer.items).toHaveLength(2);
		expect(revenue).toEqual(brl(40));
	});

	test("another tenant and a deleted row never count (#663)", async () => {
		const Orders = await seeded();
		const Report = ctx.report(Orders, { give });
		// 100 + 250 + 40 + 1000: not the deleted 700, the expired 900 or the 5000 of `b`.
		expect(
			(await Report.run({}, { context: { projectId: "a" } })).items,
		).toEqual([{ orders: 4, revenue: brl(1390) }]);
		expect(
			(await Report.run({}, { context: { projectId: "b" } })).items,
		).toEqual([{ orders: 1, revenue: brl(5000) }]);
	});

	test("another owner's rows never count, whatever the filter (#663)", async () => {
		const Orders = await seeded();
		const Report = ctx.report(Orders, {
			owner,
			filter: ["note"],
			by: ["status"],
			give,
		});
		const asked = await Report.run({ note: "eva" }, caller());
		// A group of one row is no way to it either.
		expect(asked.items).toEqual([]);
		expect((await Report.run({ note: "mine" }, caller())).items).toEqual([
			{ status: "open", orders: 1, revenue: brl(40) },
		]);
		const total = await ctx.report(Orders, { owner, give }).run({}, caller());
		expect(total.items).toEqual([{ orders: 3, revenue: brl(390) }]);
		// The control: the same rows read by hand with no condition of owner.
		class Unowned extends useCaseOf({
			name: "Unowned",
			blueprint: blueprintOf(() => ({})),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { Orders },
			response: blueprintOf((ctx) => ({ orders: ctx.integer })),
		}) {
			override async execute() {
				const [row] = await this.dependencies.Orders.aggregate({
					give: { orders: "count" },
				});
				return { orders: row?.orders ?? 0 };
			}
		}
		expect(
			(await Unowned.run({}, { context: { projectId: "a" } })).orders,
		).toBe(4);
	});

	test("the owner is matched after what a filter says (#663)", () => {
		expect(() =>
			ctx.report(ordersOf().Orders, { owner, filter: ["ownerId"], give }),
		).toThrow('filter "ownerId" is the owner key');
	});

	test("a sensitive key is refused in by, give, where and filter (#663)", () => {
		const { Orders } = ordersOf();
		const refused = (options: object) =>
			expect(() =>
				ctx.report(Orders, { give, ...options } as { give: typeof give }),
			);
		refused({ by: ["secret"] }).toThrow(
			'by names "secret", which is sensitive',
		);
		refused({ by: [{ key: "secret", every: "day" }] }).toThrow("sensitive");
		refused({ give: { total: { max: "pin" } } }).toThrow(
			'total names "pin", which is sensitive',
		);
		refused({ give: { orders: { countDistinct: "secret" } } }).toThrow(
			"sensitive",
		);
		refused({ where: ["secret"] }).toThrow('where "secret"');
		refused({ filter: ["pin"] }).toThrow('filter "pin"');
		refused({ filter: [{ key: "pin", range: true }] }).toThrow('filter "pin"');

		class Note extends entityOf(
			blueprintOf((ctx) => ({ body: ctx.string, size: ctx.integer })),
			{ name: "Note", encrypted: ["body", "size"] },
		) {}
		const Notes = repositoryOf({ entity: Note, actions: ["aggregate"] });
		for (const options of [
			{ by: ["body"], give: { n: "count" } },
			{ give: { n: { sum: "size" } } },
			{ where: ["body"], give: { n: "count" } },
			{ filter: ["size"], give: { n: "count" } },
		]) {
			expect(() => ctx.report(Notes, options as never)).toThrow(
				UseCaseUnavailable,
			);
		}
	});

	test("what aggregate and list refuse is refused at declaration (#663)", () => {
		const { Orders } = ordersOf();
		for (const options of [
			{},
			{ give: {} },
			{ give: { n: { sum: "status" } } },
			{ give: { n: { sum: "nothing" } } },
			{ give, by: ["total"] },
			{ give, maxGroups: 10_001 },
			{ give, where: ["note"] },
			{ give, where: ["total"] },
			{ give, limit: 1 },
		]) {
			expect(() => ctx.report(Orders, options as never)).toThrow(
				UseCaseUnavailable,
			);
		}
		const Listed = repositoryOf({ entity: Order, actions: ["findPage"] });
		expect(() => ctx.report(Listed as never, { give } as never)).toThrow(
			UseCaseUnavailable,
		);
	});

	test("two currencies are refused (#663)", async () => {
		const { Orders, All } = ordersOf();
		for (const currency of ["BRL", "USD"] as const) {
			await All.create({
				projectId: "a",
				ownerId: ANA,
				status: "paid",
				total: { amount: 10, currency },
				at: "2027-03-10T12:00:00Z",
				secret: "s",
				pin: 1,
			});
		}
		const run = (options: object) =>
			ctx
				.report(Orders, { give, ...options } as { give: typeof give })
				.run({}, { context: { projectId: "a" } });
		await expect(run({})).rejects.toThrow(InvalidRepositoryQuery);
		await expect(run({ by: ["status"] })).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		expect((await run({ by: [{ currency: "total" }] })).items).toHaveLength(2);
		await expect(
			run({ by: [{ currency: "total" }], maxGroups: 1 }),
		).rejects.toThrow(InvalidRepositoryQuery);
	});

	test("a name of give is data, whatever it reads like (#663)", async () => {
		const Report = ctx.report(await seeded(), {
			owner,
			give: { literal: "count" },
		});
		expect((await Report.run({}, caller())).items).toEqual([{ literal: 3 }]);
	});
});
