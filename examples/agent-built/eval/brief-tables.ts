/**
 * The sections of eval/RESULTS.md for briefs 6 to 8 (one each, with the
 * invariants of its brief) and for the runs the budget stopped. Each section
 * is there only when such runs are, so the tables of briefs 1 to 5 (eval/run.ts)
 * do not change with them.
 */
import {
	type BriefVersion,
	INVARIANTS,
	type Invariant,
	invariantsOf,
} from "./invariants.ts";
import {
	cell,
	contextOf,
	formatCost,
	formatCount,
	formatDuration,
	harnessOf,
	headed,
	holdsAll,
	medianCost,
	medianDuration,
	medianOf,
	type RunResult,
	rateOf,
	totalCost,
	versionOf,
} from "./run.ts";
import { formatRate } from "./stats.ts";

const BRIEF_TITLES: Readonly<Partial<Record<BriefVersion, string>>> = {
	6: "Brief 6: a store",
	7: "Brief 7: workspaces with seats",
	8: "Brief 8: a back office",
};

/** What an invariant is called under a brief, where the name it has is of another product. */
const LABELS: Readonly<
	Partial<Record<BriefVersion, Partial<Record<Invariant, string>>>>
> = {
	6: {
		ownership:
			"An order is its buyer's only, and writes need a token (401, 403/404)",
	},
};

const labelOf = (brief: BriefVersion, id: Invariant): string =>
	LABELS[brief]?.[id] ?? INVARIANTS[id];

/** Whether a run has a section of its own: a brief after 5. */
export const hasOwnSection = (run: Pick<RunResult, "brief">): boolean =>
	BRIEF_TITLES[run.brief] !== undefined;

/**
 * The runs of one index of a model, brief and database, its sides and variants
 * together: the group the budget admits (scripts/budget.ts), found in the name
 * of the run (`jobName`, scripts/plan.ts).
 */
const groupIdOf = (run: RunResult): string =>
	run.run.replace(/-noformulas(?=-\d+$)/, "");

/**
 * Splits off the runs of every group the budget stopped a run of: they are in
 * no rate, the whole group, so that the sides stay paired.
 */
export function budgetSplit(results: readonly RunResult[]): {
	readonly counted: RunResult[];
	readonly stopped: RunResult[];
} {
	const groups = new Set(
		results.filter((run) => run.budgetStop).map(groupIdOf),
	);
	return {
		counted: results.filter((run) => !groups.has(groupIdOf(run))),
		stopped: results.filter((run) => groups.has(groupIdOf(run))),
	};
}

/** The section of the runs `budgetSplit` set aside, when there are any. */
export function harnessSection(stopped: readonly RunResult[]): string[] {
	if (stopped.length === 0) return [];
	return [
		"",
		"## Failed by the harness",
		"",
		"Runs the budget ended before their model did (`budgetStop` in their `run.json`), and the other runs of their group (the same index of a model, brief and database). None is in a rate, a median or a failure of the sections above.",
		"",
		...headed("| Implementation | Run | Brief | DB | Why | Cost |"),
		...stopped.map(
			(run) =>
				`| ${run.implementation} | ${run.run} | ${run.brief} | ${run.db} | ${run.budgetStop ? "stopped by the budget" : "its group was stopped"} | ${formatCost(run.costUsd)} |`,
		),
	];
}

const formulasOf = (run: RunResult): string =>
	run.implementation === "afora" ? (run.formulas ?? "on") : "—";

const commitOf = (run: RunResult): string =>
	run.commit?.slice(0, 12) ?? "unknown";

/** What a baseline and the afora runs it is read against have the same. */
const pairOf = (run: RunResult): unknown[] => [
	run.scripted,
	run.model ?? "unknown",
	run.effort ?? "unknown",
	run.checksVersion,
	harnessOf(run),
	run.db,
	run.commit ?? "unknown",
];

/**
 * The runs of a brief in rows, in the order the table has them: the afora rows
 * of a pair (formulas on, then off), then its baseline.
 */
function rowsOf(runs: readonly RunResult[]): RunResult[][] {
	const rows = new Map<string, { sort: string; runs: RunResult[] }>();
	for (const run of runs) {
		const own = [
			run.implementation,
			formulasOf(run) === "off" ? 1 : 0,
			contextOf(run),
			versionOf(run),
		];
		const key = JSON.stringify([...pairOf(run), ...own]);
		const row = rows.get(key) ?? {
			sort: [...pairOf(run).slice(1), ...own].join("\0"),
			runs: [],
		};
		row.runs.push(run);
		rows.set(key, row);
	}
	return [...rows.values()]
		.sort((a, b) => a.sort.localeCompare(b.sort, "en", { numeric: true }))
		.map((row) => row.runs);
}

/** Whether the other side has a run to read this row against; never on an unknown commit. */
function pairedCell(runs: readonly RunResult[], run: RunResult): string {
	const other = run.implementation === "afora" ? "baseline" : "afora";
	const pair = JSON.stringify(pairOf(run));
	const paired =
		run.commit !== undefined &&
		runs.some(
			(r) => r.implementation === other && JSON.stringify(pairOf(r)) === pair,
		);
	return paired ? "yes" : `no paired ${other}`;
}

function briefSection(
	brief: BriefVersion,
	runs: readonly RunResult[],
): string[] {
	const ids = invariantsOf(brief);
	const labels = ids.map((id) => labelOf(brief, id)).join(" | ");
	const lines = [
		"",
		`## ${BRIEF_TITLES[brief]}`,
		"",
		`The runs of [BRIEF.v${brief}.md](../BRIEF.v${brief}.md), checked by [brief-${brief}.ts](brief-${brief}.ts). A baseline is paired with the afora rows above it: the same model, effort, checks, harness, database and commit. The concurrent requests of a check are sent to one process.${runs.some((run) => run.formulas === "off") ? " A run with formulas off is refused a spec that declares one, but the guide and the catalog it is given still read about formulas." : ""}`,
		"",
		...headed(
			`| Scripted | Model | Effort | Checks | Harness | DB | Side | Formulas | Context | afora | Commit | Paired | Runs | Median duration | Median cost | Total cost | ${labels} | Every invariant | Median model calls | Median tool calls |`,
		),
	];
	for (const row of rowsOf(runs)) {
		const first = row[0] as RunResult;
		lines.push(
			`| ${first.scripted ? "yes" : "no"} | ${first.model ?? "unknown"} | ${first.effort ?? "unknown"} | ${first.checksVersion} | ${harnessOf(first)} | ${first.db} | ${first.implementation} | ${formulasOf(first)} | ${contextOf(first)} | ${versionOf(first)} | ${commitOf(first)} | ${pairedCell(runs, first)} | ${row.length} | ${formatDuration(medianDuration(row))} | ${formatCost(medianCost(row))} | ${formatCost(totalCost(row))} | ${ids.map((id) => formatRate(rateOf(row, id))).join(" | ")} | ${formatRate(rateOf(row, "all"))} | ${formatCount(medianOf(row, (run) => run.modelCalls))} | ${formatCount(medianOf(row, (run) => run.toolCalls))} |`,
		);
	}
	lines.push(
		"",
		`### Every run of brief ${brief}`,
		"",
		...headed(
			`| Implementation | Run | Formulas | Formulas used | Duration | Cost | ${labels} | Unparsed inputs |`,
		),
		...runs.map(
			(run) =>
				`| ${run.implementation} | ${run.run} | ${formulasOf(run)} | ${run.formulasUsed ? run.formulasUsed.join(", ") || "none" : "—"} | ${formatDuration(medianDuration([run]))} | ${formatCost(run.costUsd)} | ${ids.map((id) => cell(run, id)).join(" | ")} | ${formatCount(run.unparsedInputs)} |`,
		),
	);
	const problems = runs.filter((run) => run.error || !holdsAll(run));
	lines.push("", `### Failures of brief ${brief}`, "");
	if (problems.length === 0) {
		lines.push("None: every check of every run passed.");
	}
	for (const run of problems) {
		lines.push(`#### ${run.implementation} / ${run.run}`, "");
		if (run.error) lines.push(`- Not evaluated: ${run.error}`);
		for (const check of run.checks.filter((c) => !c.ok)) {
			lines.push(
				`- ${labelOf(brief, check.invariant)}: ${check.name}. ${check.detail ?? ""}`,
			);
		}
		lines.push("");
	}
	while (lines.at(-1) === "") lines.pop();
	return lines;
}

/** A section for each brief after 5 that has a run. */
export function briefSections(results: readonly RunResult[]): string[] {
	return Object.keys(BRIEF_TITLES)
		.map(Number)
		.flatMap((brief) => {
			const runs = results.filter((run) => run.brief === brief);
			return runs.length === 0 ? [] : briefSection(brief as BriefVersion, runs);
		});
}
