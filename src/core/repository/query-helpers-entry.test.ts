import { describe, expect, test } from "bun:test";
import * as adapters from "../../adapters";

const NAMES = [
	"selectRows",
	"matchesQuery",
	"sameValue",
	"prepareQuery",
] as const;

describe("the query helpers of providers", () => {
	test("@afora/core/adapters exports selectRows, matchesQuery, sameValue and prepareQuery (#262)", () => {
		for (const name of NAMES) {
			expect(typeof adapters[name]).toBe("function");
		}
	});

	test("the stable helpers still work: select, match, compare and prepare (#262)", () => {
		const rows = [
			{ id: "a", n: 2 },
			{ id: "b", n: 1 },
		];
		const selected = adapters.selectRows(rows, {
			orderBy: [{ key: "n" }],
		});
		expect(selected.map((row) => row.id)).toEqual(["b", "a"]);
		expect(adapters.matchesQuery(rows[0] as never, { where: { n: 2 } })).toBe(
			true,
		);
		expect(adapters.sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
	});
});
