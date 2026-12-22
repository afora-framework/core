import { expect, test } from "bun:test";
import { compileSteps } from "../../steps-engine/steps-engine";
import type { Step, StepFrame } from "./actions";
import { runSteps, type StepsCall, stepsCallOf } from "./list";
import { followPath, resolveValue } from "./references";

const callOf = () =>
	stepsCallOf(
		(bound) =>
			({
				useCaseName: "Case",
				context: undefined,
				dependencies: {},
				value: (raw) =>
					resolveValue(raw, ({ root, path }) =>
						followPath(bound(root)?.result, path),
					),
				enqueue: undefined,
				holds: () => false,
			}) satisfies StepFrame,
	);

const WALKERS: [string, (steps: Step[], call: StepsCall) => Promise<void>][] = [
	["the interpreter", (steps, call) => runSteps(steps, call)],
	["the step engine", (steps, call) => compileSteps("Case", steps)(call)],
];

test.each(WALKERS)(
	"a return ends the call, and no step after it runs, on %s (#359)",
	async (_, walk) => {
		const ran: string[] = [];
		const step = (name: string): Step => ({
			run: name,
			fn: () => ran.push(name),
			as: name,
		});
		const call = callOf();
		await walk([step("a"), { return: "$a" }, step("b"), { return: 2 }], call);
		expect(ran).toEqual(["a"]);
		expect(call.returned).toEqual({ result: 1 });
	},
);

test.each(WALKERS)(
	"a nested list shares the names of the call and may end it, on %s (#359)",
	async (_, walk) => {
		const call = callOf();
		const add = (to: number) => to + 1;
		await runSteps(
			[{ run: "inner", fn: () => 1, args: [], as: "inner" }],
			call,
			[0, "steps"],
		);
		await walk([{ run: "add", fn: add, args: ["$inner"], as: "outer" }], call);
		expect(call.names.get("outer")).toEqual({ result: 2 });
		expect(call.returned).toBeUndefined();
		await runSteps([{ return: "$outer" }], call, [1, "steps"]);
		await walk([{ return: "never" }], call);
		expect(call.returned).toEqual({ result: 2 });
	},
);
