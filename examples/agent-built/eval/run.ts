/**
 * Evaluates every run: each afora run under `runs/*` (its tool calls replayed
 * through the MCP server into a fresh directory, then the generated API) and
 * each baseline under `baseline/runs/*` (its `app.ts`). Each run is checked
 * against the version of the brief its `run.json` names, on the database it
 * names. Writes eval/RESULTS.md from what the checks gave, nothing else.
 *
 *   bun eval/run.ts            # writes eval/RESULTS.md
 *   bun eval/run.ts --check    # also exits 1 when an afora run fails an invariant
 */

import { existsSync } from "node:fs";
import {
	chmod,
	mkdir,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Context, isContext } from "../scripts/context.ts";
import { readCalls, repairsOf, replay } from "../scripts/replay.ts";
import { collect, sandboxed, sandboxUser } from "../scripts/sandbox.ts";
import { type Db, isDb } from "../scripts/storage.ts";
import { USAGE_FILE, type UsageReport } from "../scripts/usage.ts";
import {
	briefSections,
	budgetSplit,
	harnessSection,
	hasOwnSection,
} from "./brief-tables.ts";
import { type HarnessVersion, isHarnessVersion } from "./harness.ts";
import {
	BRIEFS_TEXT,
	type BriefVersion,
	type Check,
	type ChecksVersion,
	type Evaluation,
	INVARIANTS,
	type Invariant,
	invariantsOf,
	isBriefVersion,
	isChecksVersion,
	LEGACY_INVARIANT_IDS,
} from "./invariants.ts";
import { formatRate, type Rate, wilson } from "./stats.ts";

const ROOT = resolve(import.meta.dir, "..");

export type Implementation = "afora" | "baseline";

/** What a run's `run.json` says about how it was made. */
export interface RunMeta {
	/** The version of the brief the run was built from, and is checked against. */
	readonly brief: BriefVersion;
	/** Where the run keeps its data: `memory` unless it says `sqlite`. */
	readonly db: Db;
	/**
	 * The version of the checks the run is scored with (`"checks"`): 1 when it
	 * names none, the version the runs made before #423 were published with.
	 */
	readonly checksVersion: ChecksVersion;
	/**
	 * The version of the harness that made the run (`"harness"`, eval/harness.ts):
	 * 1 when it names none, the harness of the runs published before #441.
	 */
	readonly harnessVersion?: HarnessVersion;
	/** The model that made the run, when it says. */
	readonly model?: string;
	readonly effort?: string;
	/** Made by scripts/eval.ts (the Claude API), not by a Claude Code session. */
	readonly scripted: boolean;
	/** Why the making of the run failed, other than an API error (the run fails every invariant). */
	readonly failure?: string;
	/** What an afora run was given in its prompt (`"context"`): `full` (guide and catalog) when it names none; `code` is the guide in code mode. */
	readonly context?: Context;
	/** The variant of the run (`"formulas"`), from brief 6. */
	readonly formulas?: "on" | "off";
	/** The formulas of the spec the run ended with (`"formulasUsed"`), from brief 6. */
	readonly formulasUsed?: readonly string[];
	/** The commit the run was made from (`"commit"`), when it says. */
	readonly commit?: string;
	/** The budget ended the run before its model did (`"budgetStop"`). */
	readonly budgetStop?: true;
	/** A cold run: the first tool of the server's list (`"entryTool"`). */
	readonly entryTool?: string;
	/** A cold run: whether it called `entryTool` before any `afora_docs` call, a call the loop rejected included (eval/cold.ts). */
	readonly cheapPath?: boolean;
	/** How long the making of the run took, from `startedAt` to `finishedAt`, when it records both. */
	readonly durationMs?: number;
	/** The version of afora the run was made with (`"aforaVersion"`), when it says. */
	readonly aforaVersion?: string;
	/** Whether the server of the run repaired the specs it wrote (`"repairs"`), when it says. */
	readonly repairs?: boolean;
	/** The estimated cost of the run in US dollars (`"costUsd"`), when it records its usage. */
	readonly costUsd?: number;
	/** The cost of each tool call, from the run's usage.json, when it has one. */
	readonly toolCosts?: readonly ToolCost[];
	/** The requests to the model (`usage.requests` of its run.json), when it records its usage. */
	readonly modelCalls?: number;
	/** The tool calls of its tool-calls.json (for a code mode run, the calls its code made), when it has one. */
	readonly toolCalls?: number;
	/** The tool inputs of the run that did not parse (`"unparsedInputs"`, harness 2). */
	readonly unparsedInputs?: number;
	/** The `urn:afora:code-mode:*` problems of a code mode run (`codeMode.problems` of its run.json). */
	readonly codeModeProblems?: number;
}

/** One tool call of a run and what it cost (scripts/usage.ts). */
export interface ToolCost {
	readonly tool: string;
	readonly costUsd: number;
}

export interface RunResult extends RunMeta {
	readonly implementation: Implementation;
	readonly run: string;
	/** Why the run could not be evaluated (no app, replay, generation or start failed). */
	readonly error?: string;
	readonly checks: readonly Check[];
	readonly passed: Readonly<Partial<Record<Invariant, boolean>>>;
}

/**
 * The `run.json` of a run: `{ "brief": 1 | 2 | 3, "db"?: "memory" | "sqlite",
 * "checks"?: 1 | 2, "model"?, "effort"?, "scripted"?: boolean }`.
 */
export async function metaOf(dir: string): Promise<RunMeta> {
	const file = join(dir, "run.json");
	if (!existsSync(file)) {
		throw new Error(`${file} is missing: it names the version of the brief.`);
	}
	const json = JSON.parse(await readFile(file, "utf8")) as Record<
		string,
		unknown
	>;
	if (!isBriefVersion(json.brief)) {
		throw new Error(`${file}: "brief" must be ${BRIEFS_TEXT}.`);
	}
	const db = json.db ?? "memory";
	if (!isDb(db)) throw new Error(`${file}: "db" must be memory or sqlite.`);
	const checksVersion = json.checks ?? 1;
	if (!isChecksVersion(checksVersion)) {
		throw new Error(`${file}: "checks" must be 1 or 2.`);
	}
	const harnessVersion = json.harness ?? 1;
	if (!isHarnessVersion(harnessVersion)) {
		throw new Error(`${file}: "harness" must be 1 or 2.`);
	}
	return {
		brief: json.brief,
		db,
		checksVersion,
		harnessVersion,
		...(typeof json.model === "string" ? { model: json.model } : {}),
		...(typeof json.effort === "string" ? { effort: json.effort } : {}),
		scripted: json.scripted === true,
		...(typeof json.error === "string" ? { failure: json.error } : {}),
		...(isContext(json.context) ? { context: json.context } : {}),
		...(json.formulas === "on" || json.formulas === "off"
			? { formulas: json.formulas }
			: {}),
		...(Array.isArray(json.formulasUsed)
			? { formulasUsed: json.formulasUsed.map(String) }
			: {}),
		...(typeof json.commit === "string" ? { commit: json.commit } : {}),
		...(json.budgetStop === true ? { budgetStop: true as const } : {}),
		...coldOf(json),
		...(typeof json.unparsedInputs === "number"
			? { unparsedInputs: json.unparsedInputs }
			: {}),
		...durationOf(json.startedAt, json.finishedAt),
		...(typeof json.aforaVersion === "string"
			? { aforaVersion: json.aforaVersion }
			: {}),
		...(typeof json.repairs === "boolean" ? { repairs: json.repairs } : {}),
		...(typeof json.costUsd === "number" ? { costUsd: json.costUsd } : {}),
		...(await toolCostsOf(dir)),
		...modelCallsOf(json.usage),
		...(await toolCallsOf(dir)),
		...codeModeProblemsOf(json.codeMode),
	};
}

/**
 * `{ entryTool, cheapPath }` of a cold run, as its run.json records them: the
 * loop computes the cheap path from every tool_use block of the run in order,
 * the calls it rejected included (eval/cold.ts). A cold run that records none
 * (it failed before the loop ended) did not reach it.
 */
function coldOf(json: Record<string, unknown>): {
	entryTool?: string;
	cheapPath?: boolean;
} {
	if (json.context !== "cold" || typeof json.entryTool !== "string") return {};
	return { entryTool: json.entryTool, cheapPath: json.cheapPath === true };
}

/** `{ modelCalls }` from the `usage` of a run.json, or nothing. */
function modelCallsOf(usage: unknown): { modelCalls?: number } {
	const requests = (usage as { requests?: unknown } | undefined)?.requests;
	return typeof requests === "number" ? { modelCalls: requests } : {};
}

/** `{ toolCalls }`: the tool calls of a run's tool-calls.json (a resource read is none), or nothing. */
async function toolCallsOf(dir: string): Promise<{ toolCalls?: number }> {
	const file = join(dir, "tool-calls.json");
	if (!existsSync(file)) return {};
	try {
		const calls = JSON.parse(await readFile(file, "utf8")) as unknown[];
		return {
			toolCalls: calls.filter(
				(call) => typeof call === "object" && call !== null && "tool" in call,
			).length,
		};
	} catch {
		return {};
	}
}

/** `{ codeModeProblems }` from the `codeMode` of a run.json, or nothing. */
function codeModeProblemsOf(codeMode: unknown): { codeModeProblems?: number } {
	const problems = (codeMode as { problems?: unknown } | undefined)?.problems;
	if (typeof problems !== "object" || problems === null) return {};
	return {
		codeModeProblems: Object.values(problems).reduce<number>(
			(sum, count) => sum + (typeof count === "number" ? count : 0),
			0,
		),
	};
}

/** The median of a count the runs record, or undefined when none does. */
export function medianOf(
	runs: readonly RunResult[],
	pick: (run: RunResult) => number | undefined,
): number | undefined {
	return median(runs.map(pick).filter((n): n is number => n !== undefined));
}

/** A count, or `—` when there is none. */
export const formatCount = (n: number | undefined): string =>
	n === undefined ? "—" : String(Math.round(n * 10) / 10);

/** `{ toolCosts }` from the usage.json of a run, or nothing when it has none. */
async function toolCostsOf(
	dir: string,
): Promise<{ toolCosts?: readonly ToolCost[] }> {
	const file = join(dir, USAGE_FILE);
	if (!existsSync(file)) return {};
	const report = JSON.parse(await readFile(file, "utf8")) as UsageReport;
	return {
		toolCosts: report.calls.flatMap((call) =>
			call.costUsd === undefined
				? []
				: [{ tool: call.tool, costUsd: call.costUsd }],
		),
	};
}

/** `{ durationMs }` from two ISO times, or nothing when either is missing or invalid. */
function durationOf(
	startedAt: unknown,
	finishedAt: unknown,
): { durationMs?: number } {
	if (typeof startedAt !== "string" || typeof finishedAt !== "string")
		return {};
	const ms = Date.parse(finishedAt) - Date.parse(startedAt);
	return Number.isFinite(ms) && ms >= 0 ? { durationMs: ms } : {};
}

/** A duration as `1m 05s`, or `—` when there is none. */
export function formatDuration(ms: number | undefined): string {
	if (ms === undefined) return "—";
	const seconds = Math.round(ms / 1000);
	const minutes = Math.floor(seconds / 60);
	return minutes > 0
		? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
		: `${seconds}s`;
}

/** The median of numbers, or undefined when there are none. */
export function median(values: readonly number[]): number | undefined {
	const sorted = [...values].sort((a, b) => a - b);
	if (sorted.length === 0) return undefined;
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? sorted[middle]
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** The median of the durations the runs record, or undefined when none does. */
export function medianDuration(runs: readonly RunResult[]): number | undefined {
	return median(
		runs
			.map((run) => run.durationMs)
			.filter((ms): ms is number => ms !== undefined),
	);
}

const costsOf = (runs: readonly RunResult[]): number[] =>
	runs
		.map((run) => run.costUsd)
		.filter((usd): usd is number => usd !== undefined);

/** The median cost of the runs that record one, or undefined when none does. */
export const medianCost = (runs: readonly RunResult[]): number | undefined =>
	median(costsOf(runs));

/** The total cost of the runs that record one, or undefined when none does. */
export function totalCost(runs: readonly RunResult[]): number | undefined {
	const costs = costsOf(runs);
	return costs.length === 0 ? undefined : costs.reduce((a, b) => a + b, 0);
}

/** Dollars as `$0.374`, or `—` when there are none. */
export function formatCost(usd: number | undefined): string {
	if (usd === undefined) return "—";
	return `$${usd < 0.01 && usd > 0 ? usd.toFixed(4) : usd.toFixed(3)}`;
}

/** The context column: what an afora run was given (`full` when it names none); `—` for a baseline. */
export function contextOf(
	result: Pick<RunResult, "implementation" | "context">,
): string {
	return result.implementation === "afora" ? (result.context ?? "full") : "—";
}

/** The afora column: the version an afora run was made with (`unknown` when it names none); `—` for a baseline. */
export function versionOf(
	result: Pick<RunResult, "implementation" | "aforaVersion">,
): string {
	return result.implementation === "afora"
		? (result.aforaVersion ?? "unknown")
		: "—";
}

/** The version of the brief a run names in its `run.json`. */
export async function briefOf(dir: string): Promise<BriefVersion> {
	return (await metaOf(dir)).brief;
}

async function runDirs(parent: string): Promise<string[]> {
	if (!existsSync(parent)) return [];
	const entries = await readdir(parent, { withFileTypes: true });
	return entries
		.filter(
			(entry) =>
				entry.isDirectory() && existsSync(join(parent, entry.name, "run.json")),
		)
		.map((entry) => entry.name)
		.sort();
}

/** A fresh SQLite file for one run, so runs never share data. */
async function databaseFor(kind: Implementation, run: string): Promise<string> {
	const dir = join(ROOT, ".tmp/eval-db");
	await mkdir(dir, { recursive: true });
	// the sandbox user writes the database of the run here
	if (sandboxUser()) await chmod(dir, 0o1777);
	const file = join(dir, `${kind}-${run}.sqlite`);
	for (const suffix of ["", "-wal", "-shm"]) {
		await rm(`${file}${suffix}`, { force: true });
	}
	return file;
}

/** How long the evaluation of one run may take, replay included; past it the run fails. */
export const EVAL_TIMEOUT_MS = Number(
	process.env.AFORA_EVAL_TIMEOUT_MS ?? 120_000,
);

/** `work`, or an error once `ms` have passed. */
async function within<T>(
	ms: number,
	what: string,
	work: Promise<T>,
): Promise<T> {
	let timer: Timer | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`${what} timed out after ${ms / 1000} seconds.`)),
			ms,
		);
	});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Runs eval/check.ts in its own process: runs never share module state, and
 * the code of the run gets the allow-listed environment, never a copy of ours
 * (scripts/sandbox.ts).
 */
async function checkInProcess(
	kind: Implementation,
	target: string,
	meta: RunMeta,
	run: string,
	timeoutMs: number,
): Promise<Evaluation> {
	const env: Record<string, string | undefined> = {};
	if (meta.db === "sqlite") env.DATABASE_PATH = await databaseFor(kind, run);
	const spawn = sandboxed(
		[
			"bun",
			"eval/check.ts",
			kind,
			target,
			String(meta.brief),
			meta.db,
			String(meta.checksVersion),
		],
		env,
	);
	const child = Bun.spawn(spawn.command, {
		cwd: ROOT,
		env: spawn.env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const { code, stdout, stderr, timedOut } = await collect(child, timeoutMs);
	if (timedOut) {
		throw new Error(
			`The evaluation timed out after ${timeoutMs / 1000} seconds.`,
		);
	}
	if (code !== 0) {
		const reason = stderr.trim().split("\n").find(Boolean) ?? `exit ${code}`;
		throw new Error(reason);
	}
	const last = stdout.trim().split("\n").at(-1) ?? "";
	return JSON.parse(last) as Evaluation;
}

const UNKNOWN_META: RunMeta = {
	brief: 2,
	db: "memory",
	checksVersion: 1,
	scripted: false,
};

const failed = (
	implementation: Implementation,
	run: string,
	meta: RunMeta,
	error: unknown,
): RunResult => ({
	implementation,
	run,
	...meta,
	error: error instanceof Error ? error.message : String(error),
	checks: [],
	passed: Object.fromEntries(
		invariantsOf(meta.brief).map((id) => [id, false]),
	) as Partial<Record<Invariant, boolean>>,
});

/** Where an evaluation reads runs from, and how long one may take (tests change both). */
export interface EvalSettings {
	readonly root?: string;
	readonly timeoutMs?: number;
}

const madeOk = (meta: RunMeta) => {
	if (meta.failure) {
		throw new Error(`The run failed while it was made: ${meta.failure}`);
	}
};

export async function evaluateAfora(
	run: string,
	{ root = ROOT, timeoutMs = EVAL_TIMEOUT_MS }: EvalSettings = {},
): Promise<RunResult> {
	const source = join(root, "runs", run);
	const dir = join(ROOT, ".tmp/eval", run);
	let meta = UNKNOWN_META;
	try {
		meta = await metaOf(source);
		madeOk(meta);
		const calls = join(source, "tool-calls.json");
		if (!existsSync(calls)) throw new Error("The run has no tool-calls.json.");
		const started = Date.now();
		await within(
			timeoutMs,
			"The replay",
			replay(await readCalls(calls), dir, {
				db: meta.db,
				brief: meta.brief,
				repairs: repairsOf(meta),
				...(meta.formulas === "off" ? { formulas: "off" as const } : {}),
			}),
		);
		const left = Math.max(1_000, timeoutMs - (Date.now() - started));
		const { checks, passed } = await checkInProcess(
			"afora",
			dir,
			meta,
			run,
			left,
		);
		return { implementation: "afora", run, ...meta, checks, passed };
	} catch (error) {
		return failed("afora", run, meta, error);
	}
}

export async function evaluateBaseline(
	run: string,
	{ root = ROOT, timeoutMs = EVAL_TIMEOUT_MS }: EvalSettings = {},
): Promise<RunResult> {
	const source = join(root, "baseline/runs", run);
	let meta = UNKNOWN_META;
	try {
		meta = await metaOf(source);
		madeOk(meta);
		if (!existsSync(join(source, "app.ts"))) {
			throw new Error("The run has no app.ts.");
		}
		const { checks, passed } = await checkInProcess(
			"baseline",
			join(source, "app.ts"),
			meta,
			run,
			timeoutMs,
		);
		return { implementation: "baseline", run, ...meta, checks, passed };
	} catch (error) {
		return failed("baseline", run, meta, error);
	}
}

/** Evaluates every run, afora first, in the order of their names. */
export async function runEval(): Promise<RunResult[]> {
	const results: RunResult[] = [];
	for (const run of await runDirs(join(ROOT, "runs"))) {
		results.push(await evaluateAfora(run));
	}
	for (const run of await runDirs(join(ROOT, "baseline/runs"))) {
		results.push(await evaluateBaseline(run));
	}
	return results;
}

export function cell(result: RunResult, invariant: Invariant): string {
	if (!invariantsOf(result.brief).includes(invariant)) return "not in brief";
	if (result.error) return "not run";
	const checks = result.checks.filter((c) => c.invariant === invariant);
	const ok = checks.filter((c) => c.ok).length;
	return `${result.passed[invariant] ? "pass" : "**FAIL**"} (${ok}/${checks.length})`;
}

/** Whether a run holds every invariant of its brief. */
export const holdsAll = (result: RunResult): boolean =>
	invariantsOf(result.brief).every((id) => result.passed[id] === true);

/** The harness of a run: 1 (the earlier one) when its run.json names none. */
export const harnessOf = (result: RunMeta): HarnessVersion =>
	result.harnessVersion ?? 1;

/** The runs of one model, effort, version of the checks, harness, brief, database and side. */
export interface Group {
	readonly scripted: boolean;
	readonly model: string;
	readonly effort: string;
	readonly checksVersion: ChecksVersion;
	readonly harnessVersion: HarnessVersion;
	readonly brief: BriefVersion;
	readonly db: Db;
	readonly implementation: Implementation;
	/** `full`, `lean` or `code` for afora, `—` for a baseline: runs given different prompts never share a group. */
	readonly context: string;
	/** The version of afora for afora runs, `—` for a baseline: runs of different releases never share a group. */
	readonly aforaVersion: string;
	readonly runs: readonly RunResult[];
}

const IMPLEMENTATIONS: readonly Implementation[] = ["afora", "baseline"];

/**
 * The runs grouped by model, effort, version of the checks, brief, database,
 * side, context and version of afora, in that order: runs scored with
 * different checks, given different prompts or made with different releases
 * never share a group.
 */
export function groupsOf(results: readonly RunResult[]): Group[] {
	const groups = new Map<string, Group & { runs: RunResult[] }>();
	for (const result of results) {
		const model = result.model ?? "unknown";
		const effort = result.effort ?? "unknown";
		const key = JSON.stringify([
			result.scripted,
			model,
			effort,
			result.checksVersion,
			harnessOf(result),
			result.brief,
			result.db,
			result.implementation,
			contextOf(result),
			versionOf(result),
		]);
		const group = groups.get(key) ?? {
			scripted: result.scripted,
			model,
			effort,
			checksVersion: result.checksVersion,
			harnessVersion: harnessOf(result),
			brief: result.brief,
			db: result.db,
			implementation: result.implementation,
			context: contextOf(result),
			aforaVersion: versionOf(result),
			runs: [],
		};
		group.runs.push(result);
		groups.set(key, group);
	}
	return [...groups.values()].sort(
		(a, b) =>
			a.model.localeCompare(b.model) ||
			a.effort.localeCompare(b.effort) ||
			a.checksVersion - b.checksVersion ||
			a.harnessVersion - b.harnessVersion ||
			a.brief - b.brief ||
			a.db.localeCompare(b.db) ||
			IMPLEMENTATIONS.indexOf(a.implementation) -
				IMPLEMENTATIONS.indexOf(b.implementation) ||
			a.context.localeCompare(b.context) ||
			a.aforaVersion.localeCompare(b.aforaVersion, "en", { numeric: true }),
	);
}

/** The share of the runs of a group that hold `invariant` (or every invariant). */
export function rateOf(
	runs: readonly RunResult[],
	invariant: Invariant | "all",
): Rate {
	const checked =
		invariant === "all"
			? runs
			: runs.filter((r) => invariantsOf(r.brief).includes(invariant));
	const passed = checked.filter((r) =>
		invariant === "all" ? holdsAll(r) : r.passed[invariant] === true,
	).length;
	return wilson(passed, checked.length);
}

/** The cells that name a group, from Model to afora. */
const groupCells = (group: Group): string =>
	`${group.model} | ${group.effort} | ${group.checksVersion} | ${group.harnessVersion} | ${group.brief} | ${group.db} | ${group.implementation} | ${group.context} | ${group.aforaVersion}`;

/** What each tool cost in the runs of a group: its calls, the median cost of a call and the total. */
export function toolCostsOfGroup(
	runs: readonly RunResult[],
): { tool: string; calls: number; median: number; total: number }[] {
	const byTool = new Map<string, number[]>();
	for (const run of runs) {
		for (const call of run.toolCosts ?? []) {
			byTool.set(call.tool, [...(byTool.get(call.tool) ?? []), call.costUsd]);
		}
	}
	return [...byTool.entries()]
		.map(([tool, costs]) => ({
			tool,
			calls: costs.length,
			median: median(costs) as number,
			total: costs.reduce((a, b) => a + b, 0),
		}))
		.sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool));
}

/** The `| --- |` row of a table: one cell for each cell of its header. */
export const rule = (header: string): string =>
	`|${header
		.split("|")
		.slice(1, -1)
		.map(() => " --- ")
		.join("|")}|`;

/** A header row and its `| --- |` row. */
export const headed = (header: string): string[] => [header, rule(header)];

function toolCostTable(groups: readonly Group[]): string[] {
	const lines = [
		...headed(
			"| Model | Effort | Checks | Harness | Brief | DB | Side | Context | afora | Tool | Calls | Median cost of a call | Total cost |",
		),
	];
	for (const group of groups) {
		for (const tool of toolCostsOfGroup(group.runs)) {
			lines.push(
				`| ${groupCells(group)} | ${tool.tool} | ${tool.calls} | ${formatCost(tool.median)} | ${formatCost(tool.total)} |`,
			);
		}
	}
	return lines;
}

function rateTable(groups: readonly Group[]): string[] {
	const lines = [
		...headed(
			`| Model | Effort | Checks | Harness | Brief | DB | Side | Context | afora | Runs | Median duration | Median cost | Total cost | ${LEGACY_INVARIANT_IDS.map((id) => INVARIANTS[id]).join(" | ")} | Every invariant | Median model calls | Median tool calls |`,
		),
	];
	for (const group of groups) {
		lines.push(
			`| ${groupCells(group)} | ${group.runs.length} | ${formatDuration(medianDuration(group.runs))} | ${formatCost(medianCost(group.runs))} | ${formatCost(totalCost(group.runs))} | ${LEGACY_INVARIANT_IDS.map((id) => formatRate(rateOf(group.runs, id))).join(" | ")} | ${formatRate(rateOf(group.runs, "all"))} | ${formatCount(medianOf(group.runs, (run) => run.modelCalls))} | ${formatCount(medianOf(group.runs, (run) => run.toolCalls))} |`,
		);
	}
	return lines;
}

/**
 * The versions of the checks the runs were scored with. Version 1 is what the
 * runs of #325 were published with; version 2 (#423) finds the owner under
 * `owner` and `ownerId` too, and compares the event another organizer tried
 * to change with the event read just before.
 */
function checksLine(results: readonly RunResult[]): string {
	const counts = new Map<ChecksVersion, number>();
	for (const result of results) {
		counts.set(
			result.checksVersion,
			(counts.get(result.checksVersion) ?? 0) + 1,
		);
	}
	const parts = [...counts.entries()]
		.sort(([a], [b]) => a - b)
		.map(
			([version, runs]) =>
				`version ${version} for ${runs} run${runs === 1 ? "" : "s"}`,
		);
	return `Each run is scored with the version of the checks its \`run.json\` names (\`"checks"\`), version 1 when it names none. Version 2 ([#423](https://github.com/afora-framework/core/issues/423)) finds the owner of an event under \`organizer\`, \`organizerId\`, \`owner\` or \`ownerId\`, and compares the event another organizer tried to change with the event read just before. Checks: ${parts.length > 0 ? parts.join(", ") : "no runs"}.`;
}

/**
 * The cold start: each row of cold runs, the share that reached the cheap
 * path (eval/cold.ts), and its median cost next to the lean row it is read
 * against (the same run with the instructions in its prompt). The target is
 * read at a measurement, not here.
 */
function coldSection(groups: readonly Group[]): string[] {
	const cold = groups.filter((g) => g.scripted && g.context === "cold");
	const lines = [
		"",
		"## Cold start",
		"",
		"`cold` (`--context cold`, [#462](https://github.com/afora-framework/core/issues/462)) is what a real session gets: the system prompt is the instructions the MCP server gives, and the first message is the brief and one line saying the project has afora set up. The cheap path is the entry tool (the first tool of the server's list, `entryTool` in the `run.json`) called before any `afora_docs` call. Each row is read against the `lean` row of the same model, effort, checks, harness, brief, database and release of afora, which has the instructions in its prompt.",
		"",
		"Target, read at each measurement: a cold run costs at most 10% more than the same run with the instructions, and reaches the cheap path in at least 9 of 10 runs. The target is pending: no measurement has read it.",
		"",
	];
	if (cold.length === 0) {
		lines.push("No run with `--context cold` has been committed yet.");
		return lines;
	}
	lines.push(
		...headed(
			"| Model | Effort | Checks | Harness | Brief | DB | afora | Runs | Cheap path | Median cost | Median cost, lean | Cold against lean |",
		),
	);
	for (const group of cold) {
		const lean = groups.find(
			(g) =>
				g.scripted &&
				g.context === "lean" &&
				g.model === group.model &&
				g.effort === group.effort &&
				g.checksVersion === group.checksVersion &&
				g.harnessVersion === group.harnessVersion &&
				g.brief === group.brief &&
				g.db === group.db &&
				g.aforaVersion === group.aforaVersion,
		);
		const reached = group.runs.filter((run) => run.cheapPath === true).length;
		const coldCost = medianCost(group.runs);
		const leanCost = lean ? medianCost(lean.runs) : undefined;
		const against =
			coldCost !== undefined && leanCost !== undefined && leanCost > 0
				? `${coldCost >= leanCost ? "+" : "-"}${Math.abs(((coldCost - leanCost) / leanCost) * 100).toFixed(1)}%`
				: "—";
		lines.push(
			`| ${group.model} | ${group.effort} | ${group.checksVersion} | ${group.harnessVersion} | ${group.brief} | ${group.db} | ${group.aforaVersion} | ${group.runs.length} | ${formatRate(wilson(reached, group.runs.length))} | ${formatCost(coldCost)} | ${formatCost(leanCost)} | ${against} |`,
		);
	}
	return lines;
}

/** The markdown of eval/RESULTS.md: deterministic, so it can be compared with the committed one. */
export function resultsMarkdown(all: readonly RunResult[]): string {
	const { counted, stopped } = budgetSplit(all);
	// briefs 6 to 8 have sections of their own, after those of 1 to 5
	const results = counted.filter((run) => !hasOwnSection(run));
	const groups = groupsOf(results);
	const scripted = groups.filter((g) => g.scripted);
	const sessions = groups.filter((g) => !g.scripted);
	const lines: string[] = [
		"# Results",
		"",
		"Generated by `bun run eval` (`eval/run.ts`) from the runs committed under `runs/` and `baseline/runs/`. Do not edit: run the evaluation again.",
		"",
		"A run is checked against the version of the brief it was built from ([1](../BRIEF.v1.md), [2](../BRIEF.md), [3](../BRIEF.v3.md), [5](../BRIEF.v5.md)) and on the database it was built for (`memory` or `sqlite`); version 1 has no owners, so its runs are not checked for ownership, and version 5 asks for changes to a finished application of version 2, with checks of its own ([brief-5.ts](brief-5.ts)). The checks are in [invariants.ts](invariants.ts). A pass rate is the runs in which every check of the invariant passed over the runs checked for it, with its 95% Wilson interval; a run that could not be evaluated (it failed while it was made, has no app, its replay or start failed, or its evaluation passed the timeout, 120 seconds by default) fails every invariant of its brief. Rates are grouped by model, effort, version of the checks, version of the harness, brief, database, side, context (what an afora run was given in its prompt: `full`, the guide and the catalog, `lean`, the guide alone, `code`, the guide alone with one tool, `execute_code`, whose code calls the tools in a sandbox, `cold`, only the instructions of the MCP server and the brief with one line, or `contract`, those instructions and a few lines, the route table of the brief compiled with `afora_from_contract`; `full` when its `run.json` names none) and version of afora (`aforaVersion`, `unknown` when its `run.json` names none), so runs scored with different checks, given different prompts or made with different releases never share a row. The harness is the version of the scripts that made the run (`harness` in its `run.json`, see [harness.ts](harness.ts)): a run whose `run.json` names none was made with the earlier harness, 1, and a run is never scored again with another one. A duration is the time the making of a run took, from the `startedAt` and `finishedAt` of its `run.json` (`—` for a run that does not record them). A cost is the estimate its `run.json` records (`costUsd`), from the usage of its requests and the prices of [scripts/prices.ts](../scripts/prices.ts); a median or total counts the runs that record one, `—` when none does. Model calls are the requests a run made to the model (from the usage its `run.json` records), tool calls the calls of its `tool-calls.json`: for a code mode run, the calls its code made, each `execute_code` being one model call; code mode problems are the `urn:afora:code-mode:*` problems its executions answered (a limit reached, an error of the code or of the executor). A code mode run that ends with no valid spec failed while it was made, with the cause.",
		"",
		checksLine(results),
		"",
		"## Scripted runs",
		"",
	];
	if (scripted.length === 0) {
		lines.push(
			"None yet: no run of `scripts/eval.ts` (the Claude API, N runs per model, brief and side) has been committed. See [Running the evaluation](../README.md#running-the-evaluation).",
		);
	} else {
		lines.push(...rateTable(scripted));
	}
	lines.push(
		"",
		"## Runs not made by the scripts",
		"",
		"Claude Code sessions that called the MCP server (afora) or wrote the file (baseline) by hand, one run per brief, with the repository open. They are not a sample: the rates below count one run each.",
		"",
	);
	if (sessions.length === 0) lines.push("None.");
	else lines.push(...rateTable(sessions));

	const costed = scripted.filter((g) => toolCostsOfGroup(g.runs).length > 0);
	lines.push(
		"",
		"## Cost by tool",
		"",
		"For each row of the scripted runs that records its usage: each tool, its calls, the median cost of a call and the total. A call costs its share of the output tokens of the response that asked for it, and the tokens its result added to the next request, written to the cache once and read by every later request (see [scripts/usage.ts](../scripts/usage.ts)). The prompt, the tool definitions and the responses that call no tool belong to no call, so the tools add up to less than the runs.",
		"",
	);
	if (costed.length === 0)
		lines.push("None: no scripted run records its usage.");
	else lines.push(...toolCostTable(costed));

	lines.push(...coldSection(groups));
	const unparsed = results.filter((r) => (r.unparsedInputs ?? 0) > 0);
	if (unparsed.length > 0) {
		lines.push(
			"",
			"## Tool inputs that did not parse",
			"",
			"Runs in which the model sent a tool input the SDK could not parse (answered with an error, see [harness.ts](harness.ts)). The request that failed is counted with the usage its stream had reported, which has no output tokens, so these runs cost a little more than recorded; only the afora side sets `eager_input_streaming`, so the effect favors afora.",
			"",
			...headed("| Implementation | Run | Unparsed inputs |"),
			...unparsed.map(
				(r) => `| ${r.implementation} | ${r.run} | ${r.unparsedInputs} |`,
			),
		);
	}
	lines.push(
		"",
		"## Every run",
		"",
		"Each cell is whether every check of the invariant passed, with the checks passed over the checks run.",
		"",
		...headed(
			`| Implementation | Run | Scripted | Model | Effort | Checks | Harness | Brief | DB | Context | afora | Duration | Cost | ${LEGACY_INVARIANT_IDS.map((id) => INVARIANTS[id]).join(" | ")} | Model calls | Tool calls | Code mode problems |`,
		),
	);
	for (const result of results) {
		lines.push(
			`| ${result.implementation} | ${result.run} | ${result.scripted ? "yes" : "no"} | ${result.model ?? "unknown"} | ${result.effort ?? "unknown"} | ${result.checksVersion} | ${harnessOf(result)} | ${result.brief} | ${result.db} | ${contextOf(result)} | ${versionOf(result)} | ${formatDuration(result.durationMs)} | ${formatCost(result.costUsd)} | ${LEGACY_INVARIANT_IDS.map((id) => cell(result, id)).join(" | ")} | ${formatCount(result.modelCalls)} | ${formatCount(result.toolCalls)} | ${formatCount(result.codeModeProblems)} |`,
		);
	}
	const problems = results.filter(
		(r) => r.error || r.checks.some((c) => !c.ok),
	);
	lines.push("", "## Failures", "");
	if (problems.length === 0) {
		lines.push("None: every check of every run passed.");
	}
	for (const result of problems) {
		lines.push(`### ${result.implementation} / ${result.run}`, "");
		if (result.error) lines.push(`- Not evaluated: ${result.error}`);
		for (const c of result.checks.filter((c) => !c.ok)) {
			lines.push(`- ${INVARIANTS[c.invariant]}: ${c.name}. ${c.detail ?? ""}`);
		}
		lines.push("");
	}
	// trimmed on its own: what follows changes no byte of it
	const tickets = lines.join("\n").trimEnd();
	const rest = [
		...briefSections(counted.filter(hasOwnSection)),
		...harnessSection(stopped),
	];
	return `${[tickets, ...rest].join("\n").trimEnd()}\n`;
}

/** Evaluates every run and writes eval/RESULTS.md; gives the results. */
export async function writeResults(): Promise<RunResult[]> {
	const results = await runEval();
	await writeFile(join(ROOT, "eval/RESULTS.md"), resultsMarkdown(results));
	return results;
}

if (import.meta.main) {
	const results = await writeResults();
	console.log(resultsMarkdown(results));
	const aforaFailed = budgetSplit(results).counted.some(
		(r) => r.implementation === "afora" && !holdsAll(r),
	);
	if (Bun.argv.includes("--check") && aforaFailed) {
		console.error("An afora run fails an invariant.");
		process.exit(1);
	}
}
