import { describe, expect, test } from "bun:test";
import { load } from "./run.ts";

// Runs the application under load: in the `load` job of the CI.
describe.skipIf(!process.env.MEMBERSHIPS_LOAD)("stop", () => {
	test("stop with a job in flight loses no delivery (#694)", async () => {
		const { measures } = await load({
			database: "sqlite",
			steady: 500,
			every: 250,
			readers: 16,
			slow: { readers: 1, delay: 100 },
		});
		// Measured only when deliveries were left pending: work was in flight.
		expect(measures.stop).toBeGreaterThan(0);
		// What `verify` claims of the store: none lost, none sent twice.
		expect(measures.invariants).toEqual([]);
	}, 30_000);
});
