/**
 * What an editor pays per keystroke on afora code, and what it shows.
 *
 * - Edit cost: type instantiations of the checker TypeScript creates after an
 *   edit (deterministic, unlike time). `CEILING` keeps today's cost from
 *   growing; lower it whenever a change makes the types cheaper. Every case
 *   also stays under `TARGET`, what IntelliSense should cost.
 * - Experience: hovers, completions, signatures and diagnostics of every case,
 *   snapshotted per mode. A change to the types must keep them, or update the
 *   snapshot (`bun run test:type-perf -u`) as a reviewed, intended change.
 *
 * `package` mode reads `dist/`: run through `bun run test:type-perf`, which
 * builds it first.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cases } from "./cases";
import { type EditCost, experience, type Mode, measureEdit } from "./harness";

if (!existsSync(join(import.meta.dir, "../../dist/index.d.ts")))
	throw new Error("dist/ is missing: run `bun run test:type-perf`.");

/**
 * Instantiations per edit, the most of both modes (source mode). Lowered on
 * 2026-12-22: the modifiers of the keys of a blueprint are read from the bare
 * marks of TypeBox, which took 6% to 9% off every case (standard use cases went
 * from 100_412 to 91_653). Measured plus 3%, the room for what 27.2 still
 * adds. Raise one only for the cost of a real feature, with a note of what it
 * is; a member of the Std context costs every case.
 */
const CEILING: Record<string, number> = {
	"bare blueprint": 35_500,
	"quick start": 46_000,
	entity: 53_900,
	repository: 54_500,
	"named providers": 51_800,
	"use case": 53_500,
	"use case with a service": 39_500,
	"use case replace": 47_500,
	"application with": 56_900,
	queries: 52_100,
	"steps use case": 54_500,
	"strict steps use case": 65_100,
	"command and output": 61_700,
	"standard use cases": 94_500,
	"client of contracts": 45_900,
	"remote service": 47_000,
};

/** About 100 ms per edit: what IntelliSense should cost. */
const TARGET = 100_000;

const modes: readonly Mode[] = ["source", "package"];
const timeout = 60_000;

const costs = new Map<string, EditCost>();
function cost(name: string, code: string, mode: Mode) {
	const key = `${mode}: ${name}`;
	let measured = costs.get(key);
	if (!measured) {
		measured = measureEdit(code, mode);
		costs.set(key, measured);
	}
	return measured;
}

for (const mode of modes) {
	describe(`${mode} mode`, () => {
		describe("edit cost", () => {
			for (const { name, code } of cases.filter((c) => c.perf)) {
				const ceiling = CEILING[name];
				if (ceiling === undefined) throw new Error(`No ceiling for ${name}`);
				test(
					`${name} stays under its ceiling`,
					() => {
						expect(cost(name, code, mode).instantiations).toBeLessThanOrEqual(
							ceiling,
						);
					},
					timeout,
				);
				test(
					`${name} meets the target`,
					() => {
						expect(cost(name, code, mode).instantiations).toBeLessThanOrEqual(
							TARGET,
						);
					},
					timeout,
				);
			}
		});
		describe("experience", () => {
			for (const { name, code } of cases) {
				test(
					name,
					() => {
						expect(experience(code, mode).join("\n")).toMatchSnapshot();
					},
					timeout,
				);
			}
		});
	});
}

afterAll(() => {
	const rows = [...costs].map(
		([key, { instantiations, ms }]) =>
			`${key.padEnd(30)} ${String(instantiations).padStart(10)} inst ${String(Math.round(ms)).padStart(6)} ms`,
	);
	console.log(`\nEdit cost (target ${TARGET} inst)\n${rows.join("\n")}`);
});
