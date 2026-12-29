import { describe, expect, test } from "bun:test";
import { evaluate } from "./invariants.ts";
import { VARIANTS } from "./variants.ts";

describe("careless variants", () => {
	for (const variant of VARIANTS) {
		test(`the careless ${variant.name} fails ${variant.fails} (#344)`, async () => {
			const checks = await evaluate(variant.open);
			const failed = checks.filter((one) => !one.ok);
			expect([...new Set(failed.map((one) => one.invariant))]).toEqual([
				variant.fails,
			]);
		}, 90_000);
	}
});
