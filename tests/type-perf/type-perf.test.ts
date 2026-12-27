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
 * 2026-12-22, twice: the modifiers of the keys of a blueprint are read from the
 * bare marks of TypeBox, which took 6% to 9% off every case; and the standard
 * plugins of `recordOf` and `entityOf` are a written interface (`StdPlugins`),
 * so a plugin costs a case only when it uses it, which took 16% to 22% off
 * those that declare a record or an entity (standard use cases went from
 * 101_410 to 85_376). The other cases rose 2.6% with the `null` of an optional
 * key of `update` (#418). Measured plus 3%. Raise one only for the cost of a
 * real feature, with a note of what it is; a member of the Std context costs
 * every case.
 */
const CEILING: Record<string, number> = {
	"bare blueprint": 36_400,
	"quick start": 43_400,
	entity: 48_800,
	"entity with formulas": 64_750,
	// The options of `authenticatable` and the use cases of an account, which only an entity that applies it pays for.
	"standard formula with options": 69_300,
	repository: 49_200,
	"named providers": 46_600,
	"use case": 48_400,
	"use case with a service": 40_600,
	"use case replace": 48_800,
	"application with": 51_900,
	queries: 47_000,
	"queries with ranges": 51_700,
	"steps use case": 49_400,
	"strict steps use case": 60_300,
	"command and output": 56_900,
	"standard use cases": 88_000,
	"client of contracts": 47_000,
	"remote service": 48_300,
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
