import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import type { Hono } from "hono";
import { hono } from "../src/index";

class Order extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.string,
		status: ctx.enumOf(["open", "paid"]),
		total: ctx.integer,
		cost: ctx.integer,
	})),
) {}

test("the filters of a list are query parameters, and one that is not declared is a 400 (#659)", async () => {
	const Orders = repositoryOf({
		entity: Order,
		provider: inMemoryProvider(),
		actions: ["findPage", "create"],
	});
	const Api = outputOf({
		name: "Api",
		commands: [
			commandOf({
				name: "Shop",
				useCases: (ctx) => ({
					list: ctx.list(Orders, {
						where: ["shopId"],
						filter: ["status", { key: "total", range: true }],
						orderBy: [{ key: "total" }],
						route: { method: "get", path: "/shops/{shopId}/orders" },
					}),
				}),
			}),
		],
		pipe: [
			hono({
				docs: {
					path: "/openapi.json",
					info: { title: "Api", version: "1.0.0" },
				},
			}),
		],
	});
	const app = Api.build() as Hono;
	for (const [shopId, status, total] of [
		["s1", "open", 5],
		["s1", "paid", 10],
		["s1", "paid", 20],
		["s2", "paid", 10],
	] as const) {
		await Orders.create({ shopId, status, total, cost: 1 });
	}
	const totals = async (query: string) => {
		const response = await app.request(`/shops/s1/orders?${query}`);
		if (response.status !== 200) return response.status;
		const { items } = (await response.json()) as {
			items: { total: number }[];
		};
		return items.map(({ total }) => total);
	};
	expect(await totals("")).toEqual([5, 10, 20]);
	expect(await totals("total.gte=10")).toEqual([10, 20]);
	expect(await totals("status=paid&total.gt=5&total.lt=20")).toEqual([10]);
	expect(await totals("cost.gte=1")).toBe(400);
	expect(await totals("cost=1")).toBe(400);
	expect(await totals("total=10")).toBe(400);
	expect(await totals("total.gte=ten")).toBe(400);
	expect(await totals("status.gte=open")).toBe(400);

	const document = (await (await app.request("/openapi.json")).json()) as {
		paths: Record<
			string,
			{
				get: { parameters: { name: string; in: string; required?: boolean }[] };
			}
		>;
	};
	const parameters =
		document.paths["/shops/{shopId}/orders"]?.get.parameters ?? [];
	expect(
		parameters.filter(({ name }) => name.startsWith("total")),
	).toMatchObject(
		["total.gt", "total.gte", "total.lt", "total.lte"].map((name) => ({
			name,
			in: "query",
		})),
	);
	expect(
		parameters.filter(({ required }) => required).map(({ name }) => name),
	).toEqual(["shopId"]);
});

test("the search of a list is the query parameter q, described and checked (#660)", async () => {
	class City extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, nick: ctx.optional.string })),
	) {}
	const Cities = repositoryOf({
		entity: City,
		provider: inMemoryProvider(),
		actions: ["findPage", "create"],
		text: ["name", "nick"],
	});
	const Api = outputOf({
		name: "Api",
		commands: [
			commandOf({
				name: "Atlas",
				useCases: (ctx) => ({
					list: ctx.list(Cities, {
						search: ["name", "nick"],
						orderBy: [{ key: "name" }],
						route: { method: "get", path: "/cities" },
					}),
				}),
			}),
		],
		pipe: [
			hono({
				docs: {
					path: "/openapi.json",
					info: { title: "Api", version: "1.0.0" },
				},
			}),
		],
	});
	const app = Api.build() as Hono;
	await Cities.create({ name: "São Paulo", nick: "Sampa" });
	await Cities.create({ name: "Rio 100%" });
	const names = async (query: string) => {
		const response = await app.request(`/cities?${query}`);
		if (response.status !== 200) return response.status;
		const { items } = (await response.json()) as { items: { name: string }[] };
		return items.map(({ name }) => name);
	};
	expect(await names("q=SAO")).toEqual(["São Paulo"]);
	expect(await names("q=%25")).toEqual(["Rio 100%"]);
	for (const all of ["", "q=", "q=%20"])
		expect(await names(all)).toEqual(["Rio 100%", "São Paulo"]);
	for (const refused of [
		"q=%CC%81",
		"q=a%00",
		`q=${"a".repeat(201)}`,
		"name.contains=a",
	])
		expect(await names(refused)).toBe(400);
	const document = (await (await app.request("/openapi.json")).json()) as {
		paths: Record<string, { get: { parameters: Record<string, unknown>[] } }>;
	};
	expect(
		document.paths["/cities"]?.get.parameters.find(({ name }) => name === "q"),
	).toMatchObject({
		in: "query",
		schema: { type: "string", maxLength: 200 },
	});
});
