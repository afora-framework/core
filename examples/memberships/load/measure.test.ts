import { describe, expect, test } from "bun:test";
import { growth, percentile } from "./measure.ts";
import { load } from "./run.ts";

describe("the measures", () => {
	test("percentiles of a known sample (#694)", () => {
		const sample = Array.from({ length: 100 }, (_, n) => 100 - n);
		expect(percentile(sample, 50)).toBe(50);
		expect(percentile(sample, 95)).toBe(95);
		expect(percentile(sample, 99)).toBe(99);
		expect(percentile([7], 99)).toBe(7);
		expect(percentile([], 50)).toBeUndefined();
	});

	test("the growth of a flat and of a rising series (#694)", () => {
		expect(growth(Array(30).fill(10))).toEqual({ by: 0, ratio: 0 });
		// The first fifth is a warm up, however high it is.
		expect(growth([99, 99, ...Array(8).fill(10)])?.by).toBe(0);
		const rising = growth(Array.from({ length: 30 }, (_, n) => 100 + n));
		expect(rising?.by).toBeGreaterThan(10);
		expect(growth([1, 2, 3])).toBeUndefined();
	});

	// Runs the application under load: in the `load` job of the CI.
	test.skipIf(!process.env.MEMBERSHIPS_LOAD)(
		"a short run gives every measure (#694)",
		async () => {
			const report = await load({
				database: "sqlite",
				steady: 2000,
				every: 500,
				// More than the mail queue sends at once, so that some wait at the stop.
				readers: 16,
				slow: { readers: 3, delay: 1000 },
			});
			const { measures } = report;
			expect(measures.answers).toBe(0);
			expect(measures.invariants).toEqual([]);
			expect(measures.frames).toBe(0);
			expect(measures.jobs).toBe(0);
			for (const measured of [
				measures.waiting,
				measures.latency,
				measures.delay,
				measures.stop,
			]) {
				expect(measured).toBeGreaterThan(0);
			}
			expect(Object.keys(report.operations)).toEqual(
				expect.arrayContaining(["mine", "plans", "draft", "again", "socket"]),
			);
			expect(report.heap.length).toBeGreaterThan(0);
			expect(report.payToFrame.count).toBe(16);
			expect(JSON.stringify(report)).not.toContain("whsec_");
		},
		30_000,
	);
});
