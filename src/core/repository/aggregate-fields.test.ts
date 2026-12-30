import { describe, expect, test } from "bun:test";
import { blueprintOf, entityOf, enumOf } from "../..";
import { blueprintFromProperties } from "../blueprint/blueprint";
import { readAggregate } from "./aggregate";
import { aggregateFields } from "./aggregate-fields";

const Status = enumOf(["open", "paid"]);

class Order extends entityOf(
	blueprintOf((ctx) => ({
		status: Status,
		total: ctx.money({ currency: "BRL" }),
		price: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		units: ctx.optional.integer,
		size: ctx.integer({ max: 5 }),
		weight: ctx.optional.number,
		code: ctx.string,
		at: ctx.dateTime,
		day: ctx.optional.date,
	})),
	{ name: "Order" },
) {}

const read = (options: object) =>
	readAggregate({ name: "Orders", entity: Order }, options);

const fieldsOf = (options: object) =>
	aggregateFields(Order, read(options).shape);

/** What the JSON Schema of each field says, and whether it may be missing. */
const described = (options: object) => {
	const fields = fieldsOf(options);
	const blueprint = blueprintFromProperties([], fields);
	const schema = JSON.parse(JSON.stringify(blueprint.schema))._type as {
		properties: Record<string, { type?: string; properties?: object }>;
		required?: string[];
	};
	return Object.fromEntries(
		Object.entries(schema.properties).map(([name, field]) => [
			name,
			[
				field.properties === undefined
					? (field.type ?? "enum")
					: Object.entries(field.properties as Record<string, { type: string }>)
							.map(([key, { type }]) => `${key}:${type}`)
							.join(","),
				schema.required?.includes(name) ? "required" : "optional",
			],
		]),
	);
};

describe("the fields of an aggregate", () => {
	test("every function and group has its field and optionality (#663)", () => {
		const options = {
			by: [
				"status",
				{ currency: "price" },
				{ key: "at", every: "month" },
				{ key: "day", every: "year" },
				"units",
			],
			give: {
				orders: "count",
				codes: { countDistinct: "code" },
				revenue: { sum: "total" },
				meanTotal: { avg: "total" },
				dearest: { max: "price" },
				meanPrice: { avg: "price" },
				sizes: { sum: "size" },
				meanSize: { avg: "size" },
				units: { max: "units" },
				weight: { sum: "weight" },
				first: { min: "code" },
				last: { max: "at" },
				earliest: { min: "day" },
			},
		};
		// "units" is a group and a value: the value takes another name.
		(options.give as Record<string, unknown>).most = options.give.units;
		delete (options.give as Partial<typeof options.give>).units;
		expect(described(options)).toEqual({
			status: ["enum", "required"],
			currency: ["string", "optional"],
			at: ["string", "required"],
			day: ["string", "optional"],
			units: ["integer", "optional"],
			orders: ["integer", "required"],
			codes: ["integer", "required"],
			revenue: ["integer", "required"],
			meanTotal: ["integer", "required"],
			dearest: ["amount:integer,currency:string", "optional"],
			meanPrice: ["amount:integer,currency:string", "optional"],
			sizes: ["integer", "required"],
			meanSize: ["number", "required"],
			most: ["integer", "optional"],
			weight: ["number", "optional"],
			first: ["string", "required"],
			last: ["string", "required"],
			earliest: ["string", "optional"],
		});
		// A sum is no value of its key: the bounds of the key do not hold it.
		expect(fieldsOf(options).sizes).not.toBe(Order.blueprint.properties.size);
		expect(
			blueprintFromProperties([], fieldsOf(options)).safeParse({
				status: "paid",
				at: "2027-01-01",
				orders: 9,
				codes: 9,
				revenue: 1,
				meanTotal: 1,
				sizes: 45,
				meanSize: 4.5,
				first: "a",
				last: "2027-01-01T00:00:00.000Z",
			}),
		).not.toHaveProperty("issues");
	});

	test("without by, only the counts are sure (#663)", () => {
		expect(
			described({
				give: {
					orders: "count",
					revenue: { sum: "total" },
					first: { min: "code" },
				},
			}),
		).toEqual({
			orders: ["integer", "required"],
			revenue: ["integer", "optional"],
			first: ["string", "optional"],
		});
	});
});
