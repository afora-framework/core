import { describe, expect, test } from "bun:test";
import {
	COMPARE_LIMITS,
	compareLimitOf,
	ENTITY_LIMITS,
} from "../bench/guard.limits";

/** The highest `flat valid` of `Entity.safeParse` against Zod 4 in 289 jobs of CI (AMD EPYC 9V45). */
const HIGHEST_RATIO = 2.53;

describe("the limits of bench/ for Entity.safeParse", () => {
	test("the Zod guard leaves the highest ratio a runner gave 15% of room (#527)", () => {
		expect(ENTITY_LIMITS["flat valid"]?.limit).toBeGreaterThanOrEqual(
			Math.floor(HIGHEST_RATIO * 1.15 * 100) / 100,
		);
	});

	test("the comparison with the base fails a slowdown of 1.3x (#527)", () => {
		const limit = COMPARE_LIMITS["afora Entity.safeParse"];
		expect(limit).toBeLessThan(1.3);
		// Room for noise: a job reached 1.23x once, and 1.15x otherwise.
		expect(limit).toBeGreaterThanOrEqual(1.2);
		expect(compareLimitOf("afora Entity.safeParse", "linux")).toBe(limit);
	});

	test("only Linux holds Entity.safeParse: on macOS one job in ten passed 1.2x by noise (#527)", () => {
		expect(compareLimitOf("afora Entity.safeParse", "darwin")).toBeUndefined();
		expect(compareLimitOf("afora blueprint.safeParse", "darwin")).toBe(1.1);
		expect(compareLimitOf("afora Record.safeParse", "linux")).toBeUndefined();
	});
});
