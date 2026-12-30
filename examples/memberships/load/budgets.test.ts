import { describe, expect, test } from "bun:test";
import {
	type BudgetName,
	brokeOnly,
	judge,
	LIMITS,
	type Measures,
} from "./budgets.ts";
import { latencyOf } from "./run.ts";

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

	test("latency with no steady sample is not measured, and fails (#694)", () => {
		expect(latencyOf({ plan: { p99: 1 } })).toBeUndefined();
		expect(latencyOf({ mine: {}, plans: { p99: 7 } })).toBe(7);
		const latency = latencyOf({});
		expect(judge({ latency }, ["latency"])[0]?.ok).toBe(false);
	});

	test("a control with nothing measured does not count (#694)", () => {
		const none: Measures = { memory: undefined };
		expect(brokeOnly(judge(none, ["memory"]), none, "memory")).toBe(false);
		const leak: Measures = { memory: PAST.memory };
		expect(brokeOnly(judge(leak, ["memory"]), leak, "memory")).toBe(true);
		// Another budget broken with it is another reason to fail.
		const both: Measures = { ...leak, frames: 1 };
		const verdicts = judge(both, ["memory", "frames"]);
		expect(brokeOnly(verdicts, both, "memory")).toBe(false);
	});
});
