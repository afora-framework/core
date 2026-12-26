import { expect, test } from "bun:test";
import { validateSpec } from "../src";

type Json = Record<string, unknown>;

/** A spec of notes, in lists, with the use case `use`. */
const specOf = (use: Json) => ({
	version: 1,
	entities: {
		Note: {
			fields: {
				listId: "string",
				title: "string",
				score: "integer",
				pin: "password",
			},
			sensitive: ["score"],
		},
	},
	repositories: {
		Notes: {
			entity: "Note",
			actions: ["findMany", "findPage"],
		},
	},
	useCases: { X: use },
});
const finding = (step: Json) =>
	specOf({
		input: { fields: { sort: "json", key: "string" } },
		dependencies: { notes: "Notes" },
		response: { fields: { found: "json" } },
		implementation: {
			steps: [{ ...step, as: "found" }, { return: { found: "$found" } }],
		},
	});
const orderOf = (spec: unknown) =>
	validateSpec(spec as never)
		.filter(({ path }) => path.includes("orderBy"))
		.map(({ code, path }) => `${code}@${path.slice(2).join(".")}`);

for (const key of ["score", "pin"]) {
	test(`SEC-124: no order of a spec goes by the sensitive key ${key}`, () => {
		const orderBy = [{ key: "title" }, { key }];
		expect(
			orderOf(
				specOf({ generic: "list", repository: "Notes", options: { orderBy } }),
			),
		).toEqual(["invalid_generic_option@options.orderBy"]);
		for (const read of ["findMany", "findPage"]) {
			expect(
				orderOf(finding({ find: `notes.${read}`, args: [{ orderBy }] })),
			).toEqual(["invalid_args@implementation.steps.0.args.0.orderBy.1.key"]);
		}
	});
}

test("SEC-124: a key that is not sensitive is fine", () => {
	expect(
		orderOf(
			finding({
				find: "notes.findMany",
				args: [{ orderBy: [{ key: "title" }] }],
			}),
		),
	).toEqual([]);
});
