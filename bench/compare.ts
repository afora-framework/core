// `bun run.ts --compare <base>` times afora as it is in this checkout against
// afora as it is in another one (`<base>` is the root of that checkout, or a
// built module), in one process and taking turns, and fails when a guarded
// row got slower than the limit. It is how a pull request is held to its base.
import { resolve } from "node:path";
import { type Contender, ENTITY, GUARDED, WATCHED } from "./contenders.ts";
import { COMPARE_LIMITS, compareLimitOf } from "./guard.limits.ts";
import { fmtNs, pairedRatio, timeCases } from "./guard.ts";
import { here, KINDS, loadAfora, loadScenarios } from "./harness.ts";
import { repositoryRows, STORE_SIZE, timeRows } from "./repository.ts";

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

export async function compare(base: string, only: string[]): Promise<boolean> {
	// Relative to where the command runs, not to this file.
	const baseFile = base.endsWith(".js")
		? resolve(base)
		: await build(resolve(base), "afora-base");
	// The head is built the same way, so that both sides are the same kind of module.
	const headFile = await build(`${here}..`, "afora-head");
	const [baseAfora, headAfora] = [
		await loadAfora(baseFile),
		await loadAfora(headFile),
	];
	const scenarioIds = only.filter((id) => id !== "repository");
	const scenarios = only.length === 0 || scenarioIds.length > 0;
	const [baseScenarios, headScenarios] = scenarios
		? await Promise.all([
				loadScenarios(scenarioIds, baseAfora),
				loadScenarios(scenarioIds, headAfora),
			])
		: [[], []];

	const pick = (contenders: Contender[], name: string, side: string) => {
		const found = contenders.find((contender) => contender.name === name);
		if (!found) throw new Error(`No "${name}" on the ${side}`);
		return { ...found, name: `${side}: ${name}` };
	};
	const timed = timeCases(
		headScenarios.flatMap((scenario, index) =>
			KINDS.map((kind) => ({
				scenario,
				kind,
				contenders: SHOWN.flatMap((name) => [
					pick(baseScenarios[index]?.contenders ?? [], name, "base"),
					pick(scenario.contenders, name, "head"),
				]),
			})),
		),
	);

	let passed = true;
	const lines = [
		"### afora against its base",
		"",
		`Best of 9 rounds of each side after a warm-up, taking turns in one process. A \`${GUARDED.replace("afora ", "")}\` row over ${COMPARE_LIMITS[GUARDED]}x its base fails the check, as does an \`${ENTITY.replace("afora ", "")}\` row over ${COMPARE_LIMITS[ENTITY]}x on Linux, or a repository row (awaited calls on a store of ${STORE_SIZE} rows, 15 rounds, held by the median of the ratios of the rounds).`,
		"",
		"| Case | Row | Base | Head | Head / base | |",
		"| --- | --- | ---: | ---: | ---: | --- |",
	];
	for (const { scenario, kind, runs } of timed) {
		for (const name of SHOWN) {
			const baseRun = runs.find((run) => run.name === `base: ${name}`);
			const headRun = runs.find((run) => run.name === `head: ${name}`);
			if (!baseRun || !headRun) continue;
			const ratio = headRun.best / baseRun.best;
			const limit = compareLimitOf(name, process.platform);
			let mark = "";
			if (limit !== undefined && ratio > limit) {
				passed = false;
				mark = "slower: fails";
			} else if (ratio > COMPARE_LIMIT) mark = "slower";
			else if (ratio < 1 / COMPARE_LIMIT) mark = "faster";
			lines.push(
				`| ${scenario} ${kind} | ${name.replace("afora ", "")} | ${fmtNs(baseRun.best)} ns | ${fmtNs(headRun.best)} ns | ${ratio.toFixed(2)}x | ${mark} |`,
			);
		}
	}
	// The repository calls, awaited, on a store of a fixed size: each held to the limit.
	if (only.length === 0 || only.includes("repository")) {
		const timedRows = await timeRows(
			{
				base: await repositoryRows(baseAfora),
				head: await repositoryRows(headAfora),
			},
			15,
			200,
		);
		for (const [name, headRow] of Object.entries(timedRows.head ?? {})) {
			const baseRow = timedRows.base?.[name];
			if (!baseRow) continue;
			// The median of the ratios of the rounds: an awaited call is noisier than a sync one.
			const ratio = pairedRatio({ name, ...headRow }, { name, ...baseRow });
			let mark = "";
			if (ratio > COMPARE_LIMIT) {
				passed = false;
				mark = "slower: fails";
			} else if (ratio < 1 / COMPARE_LIMIT) mark = "faster";
			lines.push(
				`| repository (${STORE_SIZE} rows) | ${name.replace("afora ", "")} | ${fmtNs(baseRow.best)} ns | ${fmtNs(headRow.best)} ns | ${ratio.toFixed(2)}x | ${mark} |`,
			);
		}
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
