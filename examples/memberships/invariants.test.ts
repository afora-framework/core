import { describe, expect, test } from "bun:test";
import { worldOf } from "./harness.ts";
import { check, INVARIANT_IDS } from "./invariants.ts";

describe("invariants", () => {
	for (const id of INVARIANT_IDS) {
		test(`${id} holds in memory (#344)`, async () => {
			const checks = await check(id, await worldOf());
			expect(checks.filter((one) => !one.ok)).toEqual([]);
			expect(checks.length).toBeGreaterThan(0);
		}, 30_000);
	}
});
