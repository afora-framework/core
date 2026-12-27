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
 * Instantiations per edit, the most of both modes (source mode). Raised on
 * 2026-11-11 with `variantOf` (#80): a new kind of field costs about 3% in
 * every case, most of it one more branch in the schema of a field, after the
 * branch it added to the optional fields of the context was moved last (it
 * cost 8% more where it was). Measured plus 1%.
 */
const CEILING: Record<string, number> = {
	// Raised from 35_900 with `ctx.money` (#196): one more factory of the Std
	// context costs about 30 instantiations (it was 6 under). Measured plus 1%.
	"bare blueprint": 36_400,
	// Raised from 46_700 and 55_200 with `ctx.file` and `ctx.fileOf` (#118):
	// two more members of the Std context cost about 300 instantiations
	// (0.6%) in every case; these two had less room. Measured plus 1%.
	// Raised from 47_200 and 55_800 with the `session` record plugin (#215):
	// one more plugin of the Std context costs 100 to 550 instantiations
	// (0.2% to 1%) in every case. Measured plus 1%, as are the six below.
	"quick start": 47_900,
	entity: 56_500,
	// Raised from 56_100 and 40_200 with `ctx.money` (#196): one more factory
	// of the Std context costs about 30 instantiations in every case (it takes
	// no `optional` option, which cost 500 more); these two had less room.
	// Measured plus 1%.
	repository: 56_700,
	"use case": 56_600,
	"use case with a service": 40_700,
	queries: 54_800, // from 53_700 (#215)
	"steps use case": 56_900, // from 55_800 (#215)
	// Raised from 64_900 with the check of `return` against the response
	// (about 1,900 instantiations, 3%, only with `strictSteps`). Measured plus 1%.
	"strict steps use case": 68_000, // from 66_900 (#215)
	"command and output": 66_700,
	// Raised from 52_700: already over on dev (52720 measured); `ctx.money` (#196)
	// adds about 30 more. Measured plus 1%.
	"named providers": 53_900, // from 53_300 (#215)
	// Raised from 99_000 with the `session` record plugin (#215), 99_087
	// measured: 0.5% under the target, so the next member of the Std context
	// has to be paid for elsewhere. Raised from 99_500 with the optional
	// `version` of `update`, `delete` and `restore` (#371 If-Match): 99_893
	// measured, 0.1% under the target.
	"standard use cases": 99_900,
	// The overrides that reach nested dependencies (#175) and `app.with` (#176),
	// measured on 2026-12-09, plus 1%.
	// Raised from 47_900 with jobs as dependencies (#486): the job branch of
	// `DependencyOf` costs about 2,100 (no cheaper form found). 49_525
	// measured, plus 1%.
	"use case replace": 50_000,
	"application with": 60_100,
	// `clientOf` (#306), measured on 2026-12-09, plus 1%.
	"client of contracts": 47_400,
	// `remoteServiceOf` (#314), measured on 2026-12-10, plus 1%.
	"remote service": 48_800,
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
