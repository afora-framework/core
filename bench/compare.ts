// `bun run.ts --compare <base>` times afora as it is in this checkout against
// afora as it is in another one (`<base>` is the root of that checkout, or a
// built module), taking turns in two processes, one for each order, and fails
// when a guarded row got slower than the limit. It is how a pull request is
// held to its base.
import { resolve } from "node:path";
import { type Contender, ENTITY, GUARDED, WATCHED } from "./contenders.ts";
import { COMPARE_LIMITS, compareLimitOf } from "./guard.limits.ts";
import { fmtNs, pairedRatio, type TimedCase, timeCases } from "./guard.ts";
import { here, KINDS, loadAfora, loadScenarios } from "./harness.ts";
import {
	repositoryRows,
	STORE_SIZE,
	type TimedRow,
	timeRows,
} from "./repository.ts";

/** The most a repository row may take, as a multiple of the same row on the base. */
export const COMPARE_LIMIT = 1.1;
/** Those `compareLimitOf` holds fail; the others are shown, since they move with them. */
const SHOWN = [GUARDED, WATCHED, ENTITY];

/** Builds afora from the checkout at `root` into .dist/, the way the Node leg does. */
async function build(root: string, name: string): Promise<string> {
	const out = `${here}.dist/${name}.js`;
	const built =
		await Bun.$`bun build ${root}/src/index.ts --outfile ${out} --target node --format esm --packages external`
			.nothrow()
			.quiet();
	if (built.exitCode !== 0) {
		throw new Error(`Could not build ${root}: ${built.stderr.toString()}`);
	}
	return out;
}

/**
 * The rounds of a sync row and of a repository row in one process. Two
 * processes time them, each in its own order, so a comparison has twice these.
 */
const ROUNDS = 5;
const ROW_ROUNDS = 8;
type Side = "first" | "second";
type Leg = {
	cases: TimedCase[];
	rows: Partial<Record<Side, Record<string, TimedRow>>>;
};

/**
 * Times two builds of afora in this process: `first` is loaded, warmed up and
 * timed before `second`. Nothing here knows which of them is the base.
 */
async function leg(files: Record<Side, string>, only: string[]): Promise<Leg> {
	const first = await loadAfora(files.first);
	const second = await loadAfora(files.second);
	const scenarioIds = only.filter((id) => id !== "repository");
	const scenarios = only.length === 0 || scenarioIds.length > 0;
	const firstScenarios = scenarios
		? await loadScenarios(scenarioIds, first)
		: [];
	const secondScenarios = scenarios
		? await loadScenarios(scenarioIds, second)
		: [];

	const pick = (contenders: Contender[], name: string, side: Side) => {
		const found = contenders.find((contender) => contender.name === name);
		if (!found) throw new Error(`No "${name}" on a side`);
		return { ...found, name: `${side}: ${name}` };
	};
	const cases = timeCases(
		secondScenarios.flatMap((scenario, index) =>
			KINDS.map((kind) => ({
				scenario,
				kind,
				contenders: SHOWN.flatMap((name) => [
					pick(firstScenarios[index]?.contenders ?? [], name, "first"),
					pick(scenario.contenders, name, "second"),
				]),
			})),
		),
		{ rounds: ROUNDS, swap: true },
	);
	const rows =
		only.length === 0 || only.includes("repository")
			? await timeRows(
					{
						first: await repositoryRows(first),
						second: await repositoryRows(second),
					},
					ROW_ROUNDS,
					200,
				)
			: {};
	return { cases, rows };
}

/** The middle of two ratios, or of two times: what one order adds, the other takes away. */
const between = (one: number, other: number) => Math.sqrt(one * other);

export async function compare(base: string, only: string[]): Promise<boolean> {
	// Relative to where the command runs, not to this file.
	const baseFile = base.endsWith(".js")
		? resolve(base)
		: await build(resolve(base), "afora-base");
	// The head is built the same way, so that both sides are the same kind of module.
	const headFile = await build(`${here}..`, "afora-head");
	// Each order in a process of its own: what being loaded, seeded and warmed
	// up first is worth stays for as long as the process lives.
	const run = async (first: string, second: string): Promise<Leg> => {
		const out = `${here}.dist/leg.json`;
		await Bun.$`${process.execPath} ${import.meta.path} ${out} ${first} ${second} ${only}`;
		return Bun.file(out).json();
	};
	const forward = await run(baseFile, headFile);
	const backward = await run(headFile, baseFile);

	let passed = true;
	const lines = [
		"### afora against its base",
		"",
		`Each side after a warm-up, taking turns in two processes: one loads and times the base first, the other the head, and a ratio is the middle of the two (their geometric mean), so that neither side gains by its place. A \`${GUARDED.replace("afora ", "")}\` row over ${COMPARE_LIMITS[GUARDED]}x its base fails the check, as does an \`${ENTITY.replace("afora ", "")}\` row over ${COMPARE_LIMITS[ENTITY]}x on Linux, or a repository row (awaited calls on a store of ${STORE_SIZE} rows, ${ROW_ROUNDS} rounds in each process, held by the median of the ratios of the rounds). A sync row is the best of ${ROUNDS} rounds in each process.`,
		"",
		"| Case | Row | Base | Head | Head / base | |",
		"| --- | --- | ---: | ---: | ---: | --- |",
	];
	for (const [index, { scenario, kind, runs }] of forward.cases.entries()) {
		const again = backward.cases[index]?.runs ?? [];
		for (const name of SHOWN) {
			const best = (all: typeof runs, side: Side) =>
				all.find((run) => run.name === `${side}: ${name}`)?.best;
			const baseOne = best(runs, "first");
			const headOne = best(runs, "second");
			const baseTwo = best(again, "second");
			const headTwo = best(again, "first");
			if (!baseOne || !headOne || !baseTwo || !headTwo) continue;
			const ratio = between(headOne / baseOne, headTwo / baseTwo);
			const limit = compareLimitOf(name, process.platform);
			let mark = "";
			if (limit !== undefined && ratio > limit) {
				passed = false;
				mark = "slower: fails";
			} else if (ratio > COMPARE_LIMIT) mark = "slower";
			else if (ratio < 1 / COMPARE_LIMIT) mark = "faster";
			lines.push(
				`| ${scenario} ${kind} | ${name.replace("afora ", "")} | ${fmtNs(between(baseOne, baseTwo))} ns | ${fmtNs(between(headOne, headTwo))} ns | ${ratio.toFixed(2)}x | ${mark} |`,
			);
		}
	}
	// The repository calls, awaited, on a store of a fixed size: each held to the limit.
	for (const [name, headOne] of Object.entries(forward.rows.second ?? {})) {
		const baseOne = forward.rows.first?.[name];
		const baseTwo = backward.rows.second?.[name];
		const headTwo = backward.rows.first?.[name];
		if (!baseOne || !baseTwo || !headTwo) continue;
		// The median of the ratios of the rounds: an awaited call is noisier than a sync one.
		const ratio = between(
			pairedRatio({ name, ...headOne }, { name, ...baseOne }),
			pairedRatio({ name, ...headTwo }, { name, ...baseTwo }),
		);
		let mark = "";
		if (ratio > COMPARE_LIMIT) {
			passed = false;
			mark = "slower: fails";
		} else if (ratio < 1 / COMPARE_LIMIT) mark = "faster";
		lines.push(
			`| repository (${STORE_SIZE} rows) | ${name.replace("afora ", "")} | ${fmtNs(between(baseOne.best, baseTwo.best))} ns | ${fmtNs(between(headOne.best, headTwo.best))} ns | ${ratio.toFixed(2)}x | ${mark} |`,
		);
	}
	lines.push(
		"",
		passed
			? "No guarded row is slower than the limit."
			: "A guarded row is slower than the limit. Run it again to rule out noise (`bun run bench -- --compare <checkout of the base>`), then find what the change costs.",
	);
	const text = lines.join("\n");
	console.log(text);
	if (process.env.BENCH_COMPARE_OUT) {
		await Bun.write(process.env.BENCH_COMPARE_OUT, `${text}\n`);
	}
	return passed;
}

// One of the two processes of `compare`: `<out> <first.js> <second.js> [ids]`.
if (import.meta.main) {
	const [out, first, second, ...only] = process.argv.slice(2);
	if (!out || !first || !second) throw new Error("Run `run.ts --compare`.");
	await Bun.write(out, JSON.stringify(await leg({ first, second }, only)));
}
