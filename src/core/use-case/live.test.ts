import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	contractOf,
	enumOf,
	InvalidUseCaseDeclaration,
	implementationOf,
	useCaseOf,
} from "../../index";
import { liveTopicsOf } from "./live";

// #369: the topics after whose events a query is read again.

// biome-ignore lint/suspicious/noExplicitAny: declarations of many shapes
type Any = any;

const settings = {
	name: "ListOrders",
	blueprint: blueprintOf((ctx) => ({
		id: ctx.string,
		note: ctx.optional.string,
		status: enumOf(["open", "closed"]),
		data: ctx.list.string,
		page: ctx.integer,
	})),
	response: blueprintOf((ctx) => ({ total: ctx.integer })),
	route: { method: "get", path: "/orders/{id}" },
};
const declare = (topics: unknown, changes: object = {}) =>
	useCaseOf({ ...settings, live: { topics }, ...changes } as Any);

describe("live of a use case", () => {
	test("fills its topics with the input of a call (#369)", () => {
		const input = settings.blueprint;
		const topicsFor = (topics: string[], given: object) =>
			liveTopicsOf({ input, live: { topics } }, given);
		const given = { id: "7", data: [], page: 2, status: "open" };
		expect(
			topicsFor(
				["orders", "orders/{input.id}/{input.status}", "p-{input.page}"],
				given,
			),
		).toEqual(["orders", "orders/7/open", "p-2"]);
		// A value is a text, not a pattern of the replacement.
		expect(topicsFor(["orders/{input.id}"], { ...given, id: "$&" })).toEqual([
			"orders/$&",
		]);
		expect(topicsFor(["a", "{input.id}"], { ...given, id: "a" })).toEqual([
			"a",
		]);
		expect(() => topicsFor(["orders"], {})).toThrow();
	});

	test("what cannot be followed is refused when it is declared (#369)", () => {
		expect(() => declare(["orders/{input.id}"])).not.toThrow();
		for (const topics of [
			undefined,
			[],
			[1],
			["orders/*"],
			["orders/{id}"],
			["orders//x"],
			["orders", "orders"],
			["orders/{input.nope}"],
			["orders/{input.toString}"],
			["orders/{input.note}"],
			["orders/{input.data}"],
		]) {
			expect(() => declare(topics), String(topics)).toThrow(
				InvalidUseCaseDeclaration,
			);
		}
		const blueprint = blueprintOf((ctx) => ({
			id: ctx.string,
			code: ctx.password,
		}));
		for (const changes of [
			{ route: { method: "post", path: "/orders/{id}" } },
			{ route: { ...settings.route, headers: { note: "x-note" } } },
			{ blueprint },
			{ live: { topics: ["orders"], every: 1 } },
		]) {
			expect(() => declare(["orders"], changes)).toThrow(
				InvalidUseCaseDeclaration,
			);
		}
	});

	test("a contract keeps the types of its response, and gives it to what implements it (#369)", () => {
		const contract = contractOf({
			name: "ListOrders",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: settings.response,
			route: { method: "get", path: "/orders/{id}" },
			live: { topics: ["orders"] },
		});
		expect(contract.live).toEqual({ topics: ["orders"] });
		class ListOrders extends implementationOf(contract, {}) {
			async execute({ id }: { id: string }) {
				return { total: id.length };
			}
		}
		expect(
			liveTopicsOf(
				{ input: ListOrders.blueprint, live: contract.live },
				{ id: "1" },
			),
		).toEqual(["orders"]);
	});
});
