import { describe, expect, test } from "bun:test";
import { type BudgetName, judge, LIMITS, type Measures } from "./budgets.ts";

const MB = 1024 * 1024;

/** Measures at their limit, and one step past it. */
const AT: Required<Measures> = {
	answers: 0,
	invariants: [],
	frames: 0,
	jobs: 0,
	held: 0,
	waiting: LIMITS.waiting.limit,
	latency: LIMITS.latency.limit,
	delay: LIMITS.delay.limit,
	stop: LIMITS.stop.limit,
	cost: LIMITS.cost.limit,
	memory: LIMITS.memory.limit,
};
const PAST: Required<Measures> = {
	answers: 1,
	invariants: ["nothing twice"],
	frames: 1,
	jobs: 1,
	held: 1,
	waiting: LIMITS.waiting.limit + 1,
	latency: LIMITS.latency.limit + 1,
	delay: LIMITS.delay.limit + 1,
	stop: LIMITS.stop.limit + 1,
	cost: { plans: (LIMITS.cost.limit.plans as number) + 0.01 },
	memory: { by: 8 * MB + 1, ratio: 0 },
};
const NAMES = Object.keys(AT) as BudgetName[];

describe("the budgets", () => {
	test("each budget fails past its limit and names itself (#694)", () => {
		expect(judge(AT, NAMES).filter((one) => !one.ok)).toEqual([]);
		for (const name of NAMES) {
			const failed = judge({ ...AT, [name]: PAST[name] }, NAMES).filter(
				(one) => !one.ok,
			);
			expect(failed.map((one) => one.budget)).toEqual([name]);
		}
		// A heap that grew by a tenth of itself is over, however small it is.
		expect(judge({ memory: { by: MB, ratio: 0.11 } }, ["memory"])[0]?.ok).toBe(
			false,
		);
	});

	test("a budget with nothing measured fails (#694)", () => {
		expect(judge({}, NAMES).filter((one) => one.ok)).toEqual([]);
		expect(judge({ cost: {} }, ["cost"])[0]?.ok).toBe(false);
	});
});
