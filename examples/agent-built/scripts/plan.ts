/**
 * The plan of a scripted evaluation: N runs per side, model, brief and
 * database, and a rough estimate of what it asks of the API. Nothing here
 * calls a model.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { FormulasVariant } from "../eval/contract.ts";
import {
	BRIEFS_TEXT,
	type BriefVersion,
	CURRENT_BRIEF,
	isBriefVersion,
} from "../eval/invariants.ts";
import { budgetLimit, runReservation, usdOf } from "./budget.ts";
import { type Context, isContext } from "./build-with-agent.ts";
import { DEFAULT_EFFORT, DEFAULT_MODEL, type ModelOptions } from "./claude.ts";
import type { Db } from "./storage.ts";
import { isDb, storageProblem } from "./storage.ts";

const ROOT = resolve(import.meta.dir, "..");

export type Side = "afora" | "baseline";
export const SIDES: readonly Side[] = ["afora", "baseline"];

export interface Plan {
	readonly runs: number;
	readonly models: readonly string[];
	readonly briefs: readonly BriefVersion[];
	readonly dbs: readonly Db[];
	readonly sides: readonly Side[];
	readonly effort: ModelOptions["effort"];
	/** What an afora run is given: `full` (guide and catalog in the system prompt), `lean` (guide), `code` (guide, in code mode), `cold` (only the server's instructions, and the brief with one line) or `contract` (the server's instructions and a few lines: the route table is compiled). */
	readonly context: Context;
	readonly maxTurns: number;
	/** The variants of each afora run (`--formulas`); `on` alone unless `off` is asked for. */
	readonly formulas: readonly FormulasVariant[];
	/** How many runs are made at the same time. */
	readonly parallel: number;
	readonly dryRun: boolean;
	/** `--budget`, or AFORA_EVAL_BUDGET_USD: the dollars the runs may spend. Needed to make any. */
	readonly budget?: number;
	/** `--run-cost`: what one run of a model of unknown price is held to cost. */
	readonly runCost?: number;
	/** Evaluate every run and write eval/RESULTS.md once the runs are made. */
	readonly evaluate: boolean;
}

/** One run to make. */
export interface Job {
	readonly side: Side;
	readonly model: string;
	readonly brief: BriefVersion;
	readonly db: Db;
	/** An afora run without formulas; absent, it has them. */
	readonly formulas?: "off";
	/** 1 to `runs`, within its side, model, brief, database and variant. */
	readonly index: number;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

const list = (value: string): string[] =>
	value
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);

function positive(name: string, value: string): number {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 1) {
		throw new Error(`--${name} must be a positive integer, not "${value}".`);
	}
	return number;
}

export const USAGE = `Usage: bun scripts/eval.ts [--runs 20] [--models claude-opus-5-5,claude-sonnet-5-5] [--briefs 2,3] [--db memory|sqlite|memory,sqlite] [--sides afora,baseline] [--effort high] [--context full|lean|code|cold|contract] [--max-turns 60] [--formulas on|off|on,off] [--parallel 4] --budget <usd> [--run-cost <usd>] [--dry-run] [--no-eval]`;

/**
 * The plan of `args` (the arguments after the script). Defaults: 20 runs,
 * the model of AFORA_EVAL_MODEL or claude-opus-5-5, brief 2, in memory,
 * both sides.
 */
export function planOf(
	args: readonly string[],
	env: Readonly<Record<string, string | undefined>> = process.env,
): Plan {
	const { values } = parseArgs({
		args: [...args],
		options: {
			runs: { type: "string", default: "20" },
			models: { type: "string" },
			model: { type: "string" },
			briefs: { type: "string", default: String(CURRENT_BRIEF) },
			db: { type: "string", default: "memory" },
			sides: { type: "string", default: SIDES.join(",") },
			effort: { type: "string" },
			context: { type: "string", default: "full" },
			"max-turns": { type: "string", default: "60" },
			formulas: { type: "string", default: "on" },
			parallel: { type: "string", default: "4" },
			budget: { type: "string" },
			"run-cost": { type: "string" },
			"dry-run": { type: "boolean", default: false },
			"no-eval": { type: "boolean", default: false },
		},
		strict: true,
	});
	const models = list(
		values.models ??
			values.model ??
			env.AFORA_EVAL_MODELS ??
			env.AFORA_EVAL_MODEL ??
			DEFAULT_MODEL,
	);
	const briefs = list(values.briefs).map(Number);
	for (const brief of briefs) {
		if (!isBriefVersion(brief)) {
			throw new Error(`--briefs takes ${BRIEFS_TEXT}, not "${brief}".`);
		}
	}
	const dbs = list(values.db);
	for (const db of dbs) {
		if (!isDb(db)) throw new Error(`--db takes memory or sqlite, not "${db}".`);
	}
	for (const brief of briefs as BriefVersion[]) {
		for (const db of dbs as Db[]) {
			const refused = storageProblem(brief, db);
			if (refused !== undefined) throw new Error(refused);
		}
	}
	const sides = list(values.sides);
	for (const side of sides) {
		if (!SIDES.includes(side as Side)) {
			throw new Error(`--sides takes afora and baseline, not "${side}".`);
		}
	}
	const effort = values.effort ?? env.AFORA_EVAL_EFFORT ?? DEFAULT_EFFORT;
	if (!EFFORTS.includes(effort as ModelOptions["effort"])) {
		throw new Error(`Unknown effort "${effort}".`);
	}
	if (!isContext(values.context)) {
		throw new Error(
			`--context takes full, lean, code, cold or contract, not "${values.context}".`,
		);
	}
	if (models.length === 0 || briefs.length === 0 || dbs.length === 0) {
		throw new Error("--models, --briefs and --db need at least one value.");
	}
	if (sides.length === 0) throw new Error("--sides needs at least one side.");
	const unique = <T>(items: readonly T[]) => [...new Set(items)];
	const formulas = unique(list(values.formulas));
	if (
		formulas.length === 0 ||
		formulas.some((value) => value !== "on" && value !== "off")
	) {
		throw new Error(
			`--formulas takes on, off or on,off, not "${values.formulas}".`,
		);
	}
	if (
		formulas.includes("off") &&
		(values.context !== "full" || briefs.some((brief) => brief < 6))
	) {
		throw new Error(
			"--formulas off is for briefs 6 to 8 with --context full only.",
		);
	}
	const budget = budgetLimit(values.budget, env);
	const runCost =
		values["run-cost"] === undefined
			? undefined
			: usdOf("--run-cost", values["run-cost"]);
	return {
		runs: positive("runs", values.runs),
		models: unique(models),
		briefs: unique(briefs as BriefVersion[]),
		dbs: unique(dbs as Db[]),
		sides: unique(sides as Side[]),
		effort: effort as ModelOptions["effort"],
		context: values.context,
		maxTurns: positive("max-turns", values["max-turns"]),
		formulas: formulas as FormulasVariant[],
		parallel: positive("parallel", values.parallel),
		dryRun: values["dry-run"],
		evaluate: !values["no-eval"],
		...(budget !== undefined ? { budget } : {}),
		...(runCost !== undefined ? { runCost } : {}),
	};
}

/**
 * Every run of the plan, by model, brief, database, side and index. From
 * brief 6 the index comes before the side, so that the runs of a group are
 * made one after the other and a budget that runs out leaves whole groups.
 */
export function jobsOf(plan: Plan): Job[] {
	const jobs: Job[] = [];
	for (const model of plan.models) {
		for (const brief of plan.briefs) {
			for (const db of plan.dbs) {
				const made: Job[] = [];
				for (const side of plan.sides) {
					// the baseline has no variant
					const variants: readonly FormulasVariant[] =
						side === "afora" ? plan.formulas : ["on"];
					for (const variant of variants) {
						const off = variant === "off" ? { formulas: "off" as const } : {};
						for (let index = 1; index <= plan.runs; index++) {
							made.push({ side, model, brief, db, index, ...off });
						}
					}
				}
				// a stable sort: the sides keep their order within an index
				if (brief >= 6) made.sort((a, b) => a.index - b.index);
				jobs.push(...made);
			}
		}
	}
	return jobs;
}

/** The directory name of a job: `<stamp>-<model>-b<brief>-<db>-<index>`, with `-noformulas` before the index of a run without them. */
export function jobName(job: Job, stamp: string): string {
	const model = job.model.toLowerCase().replace(/[^a-z0-9.-]+/g, "-");
	const variant = job.formulas === "off" ? "-noformulas" : "";
	return `${stamp}-${model}-b${job.brief}-${job.db}${variant}-${job.index}`;
}

/** The group of a job: the runs a budget admits together (scripts/budget.ts). */
export const groupOf = (job: Job): string =>
	`${job.model} b${job.brief} ${job.db} ${job.index}`;

/**
 * The reservation of each group of the jobs, in their order; a group of a
 * model of unknown price, with no `--run-cost`, has none.
 */
export function reservationsOf(
	jobs: readonly Job[],
	runCost?: number,
): Map<string, number | undefined> {
	const groups = new Map<string, number | undefined>();
	for (const job of jobs) {
		const id = groupOf(job);
		const run = runReservation(job.side, job.model, runCost);
		const held = groups.has(id) ? groups.get(id) : 0;
		groups.set(
			id,
			run === undefined || held === undefined ? undefined : held + run,
		);
	}
	return groups;
}

/** What --dry-run says of the budget: what guarantees every run of the plan. */
function budgetLines(plan: Plan): string[] {
	const reservations = [...reservationsOf(jobsOf(plan), plan.runCost).values()];
	const known = reservations.filter((usd) => usd !== undefined);
	if (known.length < reservations.length) {
		return [
			"  budget   a model has no price: --run-cost <usd>, what one run is held to cost, is needed, and --budget <usd>",
		];
	}
	const whole = known.reduce((total, usd) => total + usd, 0);
	// rounded up to the cent, and never by the error of a sum of floats
	const cents = Math.ceil(whole * 100 - 1e-6) / 100;
	return [
		`  budget   $${cents.toFixed(2)} is the budget that guarantees the whole plan${plan.budget === undefined ? "; a run needs --budget <usd>, there is no default" : `; given: $${plan.budget.toFixed(2)}`}`,
	];
}

// --- the estimate ---

/** About 4 characters a token, for English and code. */
export const tokens = (text: string | number): number =>
	Math.ceil((typeof text === "number" ? text : text.length) / 4);

/** Assumed, not measured: what the model thinks before each tool call. */
export const THINKING_PER_TURN = 1_000;

/** What the estimate of one run is made from, in characters. */
export interface RunShape {
	/** System prompt, tool definitions and brief: sent with every request. */
	readonly fixed: number;
	/** Per turn: the tool call written, and its result read. */
	readonly turns: readonly { readonly call: number; readonly result: number }[];
}

export interface Estimate {
	readonly requests: number;
	/** Input tokens over every request, most of them cache reads. */
	readonly input: number;
	readonly output: number;
}

/**
 * The tokens of one run of this shape, on either side: one request per turn,
 * each with the fixed part and the turns before it (the conversation grows),
 * plus a last request that ends the run.
 */
export function estimateRun(shape: RunShape): Estimate {
	const fixed = tokens(shape.fixed);
	let input = 0;
	let output = 0;
	let history = 0;
	for (const turn of [...shape.turns, { call: 200, result: 0 }]) {
		input += fixed + history;
		const written = tokens(turn.call) + THINKING_PER_TURN;
		output += written;
		history += written + tokens(turn.result);
	}
	return { requests: shape.turns.length + 1, input, output };
}

/**
 * The turns of a baseline run, assumed (no scripted baseline run exists to
 * measure): write app.ts, check, smoke a few requests, then once more after a
 * fix. `answer` is the size of app.ts.
 */
export function baselineTurns(
	answer: number,
): { call: number; result: number }[] {
	const round = [
		{ call: answer, result: 100 },
		{ call: 50, result: 500 },
		{ call: 1_500, result: 4_000 },
	];
	return [...round, ...round];
}

/** Assumed, not measured: the tool calls the code of one execute_code makes. */
export const CALLS_PER_EXECUTION = 3;

/** Assumed: the code around the calls of one execution, in characters. */
export const CODE_OVERHEAD = 300;

/**
 * The turns of a code mode run, from those of a direct run: the same calls,
 * `CALLS_PER_EXECUTION` to an execute_code, whose code is their inputs and
 * some code around them, and whose result is what they answered (code that
 * returns what its calls gave, the most it can return without reading less).
 */
export function codeTurns(
	turns: readonly { call: number; result: number }[],
	perExecution = CALLS_PER_EXECUTION,
): { call: number; result: number }[] {
	const out: { call: number; result: number }[] = [];
	for (let i = 0; i < turns.length; i += perExecution) {
		const group = turns.slice(i, i + perExecution);
		out.push({
			call: CODE_OVERHEAD + group.reduce((sum, turn) => sum + turn.call, 0),
			result: group.reduce((sum, turn) => sum + turn.result, 0),
		});
	}
	return out;
}

/** What the context line of the plan says an afora run gets. */
const CONTEXT_TEXT: Readonly<Record<Context, string>> = {
	full: "the guide and the catalog in the system prompt",
	lean: "the guide in the system prompt",
	code: "the guide in the system prompt, and execute_code as the one tool",
	cold: "only the instructions of the MCP server in the system prompt, and one line with the brief",
	contract:
		"the instructions of the MCP server and a few lines, the route table of the brief compiled with afora_from_contract",
};

/** The reference runs the shape of a run is measured on. */
export const REFERENCE = {
	afora: join(ROOT, "runs/claude-code-2/tool-calls.json"),
	baseline: join(ROOT, "baseline/runs/claude-code-2/app.ts"),
} as const;

export async function baselineAnswerChars(): Promise<number> {
	return (await readFile(REFERENCE.baseline, "utf8")).length;
}

const format = (value: number) => value.toLocaleString("en-US");

export interface PlanRow {
	readonly side: Side;
	readonly brief: BriefVersion;
	readonly db: Db;
	readonly runs: number;
	readonly estimate: Estimate;
}

/** The text --dry-run prints: what would be run, and roughly what it costs in tokens. */
export function planText(
	plan: Plan,
	rows: readonly PlanRow[],
	build?: string,
): string {
	const jobs = jobsOf(plan).length;
	const sum = (pick: (row: PlanRow) => number) =>
		rows.reduce((total, row) => total + pick(row) * row.runs, 0);
	const requests = sum((row) => row.estimate.requests);
	const input = sum((row) => row.estimate.input);
	const output = sum((row) => row.estimate.output);
	const table = [
		[
			"side",
			"brief",
			"db",
			"runs",
			"requests",
			"input tokens",
			"output tokens",
		],
		...rows.map((row) => [
			row.side,
			String(row.brief),
			row.db,
			format(row.runs),
			`~${format(row.estimate.requests * row.runs)}`,
			`~${format(row.estimate.input * row.runs)}`,
			`~${format(row.estimate.output * row.runs)}`,
		]),
		[
			"total",
			"",
			"",
			format(jobs),
			`~${format(requests)}`,
			`~${format(input)}`,
			`~${format(output)}`,
		],
	];
	const widths = (table[0] ?? []).map((_, column) =>
		Math.max(...table.map((row) => (row[column] ?? "").length)),
	);
	const lines = table.map((row) =>
		row
			.map((cell, column) =>
				column >= 3
					? cell.padStart(widths[column] ?? 0)
					: cell.padEnd(widths[column] ?? 0),
			)
			.join("  ")
			.trimEnd(),
	);
	return [
		`Plan: ${plan.runs} runs per side, model, brief and database: ${format(jobs)} runs.`,
		`  models   ${plan.models.join(", ")}`,
		`  briefs   ${plan.briefs.join(", ")}`,
		`  db       ${plan.dbs.join(", ")}`,
		`  sides    ${plan.sides.join(", ")}`,
		`  effort   ${plan.effort}, at most ${plan.maxTurns} turns per afora run, ${plan.parallel} runs at a time`,
		...(plan.formulas.includes("off")
			? [`  formulas ${plan.formulas.join(", ")} (afora runs)`]
			: []),
		...budgetLines(plan),
		...(build ? [`  build    ${build}`] : []),
		`  context  ${plan.context} (afora runs: ${CONTEXT_TEXT[plan.context]})`,
		"",
		"By side, brief and database, over every model:",
		...lines.map((line) => `  ${line}`),
		"",
		`Rough: ~4 characters a token, prompts measured on this checkout, an afora run shaped like runs/claude-code-2 (its tool calls and results, replayed), a baseline run assumed to write a file like baseline/runs/claude-code-2/app.ts, check it and smoke it twice (6 tool calls), and assumed thinking (${format(THINKING_PER_TURN)} tokens per turn).${plan.context === "code" ? ` In code mode, an afora run is assumed to make the same calls, ${CALLS_PER_EXECUTION} to an execute_code, sending their inputs and ${format(CODE_OVERHEAD)} characters of code and reading back what they answered.` : ""}${plan.context === "contract" ? " In the contract context the turns of an afora run are measured instead: the route table compiled and the draft written, each open question answered with its first option." : ""} Most input tokens are cache reads of the system prompt and the conversation so far.`,
	].join("\n");
}
