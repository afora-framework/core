import { describe, expect, test } from "bun:test";
import { operationToolsOf } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	InvalidOutputStage,
	outputOf,
	useCaseOf,
} from "../../index";

let runs = 0;
class Mine extends useCaseOf({
	name: "Mine",
	blueprint: blueprintOf((ctx) => ({ wait: ctx.number })),
	response: blueprintOf((ctx) => ({ by: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: { context: { userId: "subject" } },
}) {
	override async execute() {
		runs++;
		await Bun.sleep(this.input.wait);
		return { by: this.context.userId };
	}
}
const { operations } = outputOf({
	name: "Notes",
	commands: [commandOf({ name: "Notes", useCases: { mine: Mine } })],
});
const person = (subject: string) => ({ subject, scopes: [] });

describe("operationToolsOf", () => {
	test("each call has its own principal, at once too (#370)", async () => {
		const { call } = operationToolsOf(operations);
		const results = await Promise.all(
			[
				["slow", 10],
				["fast", 1],
			].map(([who, wait]) =>
				call("notes_mine", { wait }, { principal: person(who as string) }),
			),
		);
		expect(results).toEqual([
			{ value: { by: "slow" } },
			{ value: { by: "fast" } },
		]);
		expect(
			await call("notes_mine", { wait: 0 }, { principal: null }),
		).toMatchObject({ problem: { status: 401 } });
	});

	test("an aborted signal runs nothing (#370)", async () => {
		const { call } = operationToolsOf(operations);
		const before = runs;
		const result = await call(
			"notes_mine",
			{ wait: 0 },
			{ principal: person("a"), signal: AbortSignal.abort() },
		);
		expect(result).toMatchObject({ problem: { status: 500 } });
		expect(runs).toBe(before);
	});

	test("refuses what it cannot build, naming who asked (#370)", () => {
		expect(() => operationToolsOf(operations, { include: ["no"] })).toThrow(
			InvalidOutputStage,
		);
		expect(() => operationToolsOf(operations, { include: ["no"] })).toThrow(
			"operationToolsOf.include names",
		);
		expect(() =>
			operationToolsOf(operations, { prefix: "x".repeat(130), source: "mine" }),
		).toThrow("mine tool name");
	});
});
