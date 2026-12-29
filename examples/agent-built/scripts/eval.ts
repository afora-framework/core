/**
 * The scripted evaluation: N runs per side (afora, baseline), per model, per
 * brief and per database, made with the Claude API, then every run evaluated
 * into eval/RESULTS.md.
 *
 *   bun scripts/eval.ts --runs 20 --models claude-opus-5-5,claude-sonnet-5-5 --briefs 2,3 [--db sqlite] --budget 100
 *   bun scripts/eval.ts ... --dry-run    # prints the plan and a token estimate, calls nothing
 *
 * --formulas on,off makes each afora run of briefs 6 to 8 with and without
 * formulas (`on` alone by default). --models also takes openrouter:<vendor>/<model> (scripts/openrouter.ts, with
 * --run-cost). Without ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) for a
 * Claude model, or OPENROUTER_API_KEY for an openrouter: one, it exits 1 before
 * any run, unless --dry-run. A run that hits an API error is retried from scratch
 * (its directory removed) up to 3 times, then left out and reported; a run
 * that fails for any other reason, or ends without a working app, stays and
 * fails the evaluation.
 *
 * No run is made without a budget (scripts/budget.ts): it exits 2 before the
 * key is read. When the budget stops a run, or leaves a group of runs unmade,
 * it exits 4, after the secret scan and the evaluation.
 */
import { existsSync } from "node:fs";
import {
	appendFile,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { ModelTransportFailed } from "../../../packages/ai/src/exceptions.ts";
import { tableOf, upsertOfDraft } from "../eval/contract.ts";
import { CURRENT_HARNESS } from "../eval/harness.ts";
import { holdsAll, writeResults } from "../eval/run.ts";
import { Budget, type Meter, NO_BUDGET, unpricedProblem } from "./budget.ts";
import { buildBaselineRun } from "./build-baseline.ts";
import {
	buildAgentRun,
	systemPrompt,
	toolsOf,
	userPrompt,
} from "./build-with-agent.ts";
import {
	aforaVersion,
	checkoutCommit,
	clientOrExit,
	isOpenRouter,
	serverRepairs,
	stampOf,
	transcriptSha256,
	usageFields,
	usedSecrets,
} from "./claude.ts";
import { codeModeOf } from "./code-mode.ts";
import { connectMcp } from "./mcp.ts";
import {
	isOpenRouterId,
	NoProviderCost,
	openRouterClient,
} from "./openrouter.ts";
import {
	baselineAnswerChars,
	baselineTurns,
	codeTurns,
	estimateRun,
	groupOf,
	type Job,
	jobName,
	jobsOf,
	type Plan,
	type PlanRow,
	planOf,
	planText,
	REFERENCE,
	type RunShape,
	reservationsOf,
	USAGE,
} from "./plan.ts";
import { baselineInstructions } from "./prompts.ts";
import { readCalls, replay } from "./replay.ts";
import { briefText, type Db } from "./storage.ts";
import { BASELINE_TOOL_DEFINITIONS } from "./workspace.ts";

const ROOT = resolve(import.meta.dir, "..");
const ATTEMPTS = 3;

/** An executor that runs nothing: the estimate reads the definition of execute_code, never calls it. */
const NO_EXECUTOR = {
	run: async () => ({
		ok: false as const,
		problem: { kind: "error" as const, message: "Not run." },
	}),
};

/**
 * The turns of a `contract` run of `brief`, measured: its route table sent to
 * afora_from_contract, and the draft written with each open question answered.
 */
export async function contractTurns(
	brief: string,
	db: Db,
): Promise<{ call: number; result: number }[]> {
	const dir = await mkdtemp(join(tmpdir(), "afora-estimate-"));
	const mcp = await connectMcp(dir, db);
	try {
		const contract = { contract: tableOf(brief) };
		const draft = await mcp.callTool("afora_from_contract", contract);
		const turn = {
			call: JSON.stringify(contract).length,
			result: draft.text.length,
		};
		// A brief with no route table gets questions, and no draft to write.
		if (draft.isError || JSON.parse(draft.text).draft === null) return [turn];
		const upsert = upsertOfDraft(draft.text);
		const written = await mcp.callTool("afora_spec_upsert", upsert);
		return [
			turn,
			{ call: JSON.stringify(upsert).length, result: written.text.length },
		];
	} finally {
		await mcp.close();
		await rm(dir, { recursive: true, force: true });
	}
}

/** The shape of each run of the plan, measured without calling a model. */
async function rowsOf(plan: Plan): Promise<PlanRow[]> {
	// the turns of an afora run: the reference run's calls, replayed for their results
	const turns: { call: number; result: number }[] = [];
	if (plan.sides.includes("afora") && plan.context !== "contract") {
		const dir = join(ROOT, ".tmp/estimate");
		await replay(await readCalls(REFERENCE.afora), dir, {
			onResult: (call, result) => {
				turns.push({
					call: "tool" in call ? JSON.stringify(call.arguments).length : 0,
					result: result.text.length,
				});
			},
		});
		await rm(dir, { recursive: true, force: true });
	}
	const answer = await baselineAnswerChars();
	const baselineToolsChars = JSON.stringify(BASELINE_TOOL_DEFINITIONS).length;
	const fixedAfora = new Map<Db, number>();
	for (const db of plan.dbs) {
		if (!plan.sides.includes("afora")) break;
		const dir = await mkdtemp(join(tmpdir(), "afora-estimate-"));
		const mcp = await connectMcp(dir, db);
		try {
			// brief 2 instructions: brief 3 ones are a sentence shorter
			const system = await systemPrompt(mcp, db, undefined, plan.context);
			// in code mode the one tool is execute_code, its description the declarations of the tools
			const tools = JSON.stringify(
				plan.context === "code"
					? (await codeModeOf(mcp, NO_EXECUTOR, () => {})).definition
					: await toolsOf(mcp),
			);
			fixedAfora.set(db, system.length + tools.length);
		} finally {
			await mcp.close();
			await rm(dir, { recursive: true, force: true });
		}
	}
	const rows: PlanRow[] = [];
	for (const brief of plan.briefs) {
		for (const db of plan.dbs) {
			const text = await briefText(brief, db);
			// a cold run's first message holds one line more
			const first = userPrompt(text, plan.context);
			const own =
				plan.context === "contract" && plan.sides.includes("afora")
					? await contractTurns(text, db)
					: turns;
			for (const side of plan.sides) {
				const shape: RunShape =
					side === "afora"
						? {
								fixed: (fixedAfora.get(db) ?? 0) + first.length,
								turns: plan.context === "code" ? codeTurns(own) : own,
							}
						: {
								fixed:
									baselineInstructions(db, brief).length +
									baselineToolsChars +
									text.length,
								turns: baselineTurns(answer),
							};
				rows.push({
					side,
					brief,
					db,
					runs:
						plan.runs *
						plan.models.length *
						(side === "afora" ? plan.formulas.length : 1),
					estimate: estimateRun(shape),
				});
			}
		}
	}
	return rows;
}

/** Where runs are written, and how long to wait between attempts (tests change both). */
export interface MakeRunSettings {
	readonly root?: string;
	readonly backoffMs?: number;
}

/** Whether an error comes from the API of a model (or the network on the way to it). */
export const isApiError = (error: unknown): boolean =>
	error instanceof Anthropic.APIError || error instanceof ModelTransportFailed;

/**
 * Adds `"error"` to the run.json of a run that failed for another reason than
 * the API, with the usage and cost of the requests it recorded before it did,
 * the hash of its transcript and its stop (`error`, unless it recorded one).
 */
async function markFailed(dir: string, reason: string): Promise<void> {
	const file = join(dir, "run.json");
	let json: Record<string, unknown> = {};
	try {
		json = JSON.parse(await readFile(file, "utf8"));
	} catch {}
	await mkdir(dir, { recursive: true });
	const sha = await transcriptSha256(dir);
	await writeFile(
		file,
		`${JSON.stringify({ harness: CURRENT_HARNESS, stop: "error", ...json, ...(sha ? { transcriptSha256: sha } : {}), ...(await usageFields(dir)), error: reason })}\n`,
	);
}

/** Says in the run.json of a run that the budget ended it: it is in no rate. */
async function markStopped(dir: string): Promise<void> {
	const file = join(dir, "run.json");
	const json = JSON.parse(await readFile(file, "utf8"));
	await writeFile(
		file,
		`${JSON.stringify({ ...json, stop: "budget", budgetStop: true, ...(await usageFields(dir)) })}\n`,
	);
}

/**
 * Makes one run. An API error (the API answered with an error, or could not
 * be reached) starts it again from scratch, up to ATTEMPTS times, then the
 * run is left out (undefined). Any other failure keeps the run, with the
 * error in its run.json: it is a run that failed, counted as failing every
 * invariant, not one to make again. A reply with no cost (NoProviderCost) is
 * thrown on: the whole evaluation ends.
 */
export async function makeRun(
	client: Anthropic,
	plan: Pick<Plan, "effort" | "maxTurns"> &
		Partial<Pick<Plan, "context" | "runCost">>,
	job: Job,
	name: string,
	budget: Meter,
	{ root = ROOT, backoffMs = 5_000 }: MakeRunSettings = {},
): Promise<string | undefined> {
	const parent = job.side === "afora" ? "runs" : "baseline/runs";
	const dir = join(root, parent, name);
	const options = { model: job.model, effort: plan.effort };
	const run = {
		options,
		brief: job.brief,
		db: job.db,
		maxTurns: plan.maxTurns,
		context: plan.context ?? "full",
		budget,
		...(plan.runCost !== undefined ? { runCost: plan.runCost } : {}),
		...(job.formulas ? { formulas: job.formulas } : {}),
	};
	for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
		try {
			if (job.side === "afora") {
				const { calls, turns, stop } = await buildAgentRun(client, run, dir);
				return `${calls} tool calls in ${turns} turns, stopped on ${stop}`;
			}
			const { calls, turns, stop, wrote } = await buildBaselineRun(
				client,
				run,
				dir,
			);
			return `${calls} tool calls in ${turns} turns, stopped on ${stop}${wrote ? "" : " (no app.ts)"}`;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			if (error instanceof NoProviderCost) {
				await markStopped(dir);
				throw error;
			}
			if (!isApiError(error)) {
				await markFailed(dir, reason);
				console.error(
					`${parent}/${name}: failed, kept as a failing run: ${reason}`,
				);
				return `failed: ${reason}`;
			}
			await rm(dir, { recursive: true, force: true });
			console.error(
				`${parent}/${name}: attempt ${attempt}/${ATTEMPTS}: API error ${(error as { status?: number }).status ?? "(no status)"}: ${reason}`,
			);
			if (attempt < ATTEMPTS) await Bun.sleep(backoffMs * attempt);
		}
	}
	return undefined;
}

/**
 * The files under `dirs` that hold one of `secrets`, by path: what the workflow
 * is about to upload, looked at before it does. No secret is ever printed.
 */
export async function filesHolding(
	secrets: string | readonly string[],
	dirs: readonly string[],
): Promise<string[]> {
	const needles = [secrets].flat().map((secret) => Buffer.from(secret));
	const found: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile()) {
				const bytes = await readFile(full);
				if (needles.some((needle) => bytes.includes(needle))) found.push(full);
			}
		}
	};
	for (const dir of dirs) if (existsSync(dir)) await walk(dir);
	return found.sort();
}

/** What became of the runs of a plan, by their path (`runs/<name>`). */
export interface Made {
	/** Left out after API errors. */
	readonly missing: string[];
	/** Stopped by the budget before they ended. */
	readonly stopped: string[];
	/** Never made: their group did not fit the budget. */
	readonly notMade: string[];
}

const labelOf = (job: Job, stamp: string): string =>
	`${job.side === "afora" ? "runs" : "baseline/runs"}/${jobName(job, stamp)}`;

async function stoppedOnBudget(dir: string): Promise<boolean> {
	try {
		const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		return run.budgetStop === true;
	} catch {
		return false;
	}
}

/**
 * Makes the runs of `jobs`, `plan.parallel` at a time, each group of them
 * admitted by `budget` whole or not at all. A group that does not fit while
 * others hold the budget is tried again once their runs are made.
 */
export async function makeRuns(
	client: Anthropic,
	plan: Parameters<typeof makeRun>[1] & Pick<Plan, "parallel" | "runCost">,
	jobs: readonly Job[],
	budget: Budget,
	stamp: string,
	{
		log = console.log,
		...settings
	}: MakeRunSettings & { readonly log?: (line: string) => void } = {},
): Promise<Made> {
	const missing: string[] = [];
	const stopped: string[] = [];
	const reservations = reservationsOf(jobs, plan.runCost);
	const left = new Map<string, number>();
	for (const job of jobs) {
		left.set(groupOf(job), (left.get(groupOf(job)) ?? 0) + 1);
	}
	let done = 0;
	const pass = async (pending: readonly Job[]): Promise<Job[]> => {
		const admitted = new Map<string, boolean>();
		const refused: Job[] = [];
		let next = 0;
		const worker = async () => {
			while (next < pending.length) {
				const job = pending[next++] as Job;
				const id = groupOf(job);
				const reservation = reservations.get(id);
				if (!admitted.has(id)) {
					admitted.set(
						id,
						reservation !== undefined && budget.admit({ id, reservation }),
					);
				}
				if (!admitted.get(id) || budget.halted) {
					refused.push(job);
					continue;
				}
				const label = labelOf(job, stamp);
				log(`${label}: started`);
				let outcome: string | undefined;
				try {
					outcome = await makeRun(
						client,
						plan,
						job,
						jobName(job, stamp),
						budget.of({ id }),
						settings,
					);
				} catch (error) {
					if (!(error instanceof NoProviderCost)) throw error;
					budget.halt();
					console.error(error.message);
					outcome = error.message;
				}
				done++;
				if (outcome === undefined) missing.push(label);
				else if (await stoppedOnBudget(join(settings.root ?? ROOT, label))) {
					stopped.push(label);
				}
				log(
					`[${done}/${jobs.length}] ${label}: ${outcome ?? "left out after API errors"}`,
				);
				const remaining = (left.get(id) ?? 1) - 1;
				left.set(id, remaining);
				if (remaining === 0) budget.release({ id });
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(plan.parallel, pending.length) }, worker),
		);
		return refused;
	};
	let pending: readonly Job[] = jobs;
	while (pending.length > 0) {
		const refused = await pass(pending);
		if (refused.length === pending.length) break;
		// in the order of the plan, not in the one the workers refused them in
		pending = jobs.filter((job) => refused.includes(job));
	}
	return {
		missing,
		stopped,
		notMade: pending.map((job) => labelOf(job, stamp)),
	};
}

/**
 * The budget of a plan, or a throw that names the flag at fault: none given,
 * a model of unknown price with no `--run-cost`, or too small for any group.
 */
export function budgetOfPlan(plan: Plan): Budget {
	const malformed = plan.models.find(
		(model) => isOpenRouter(model) && !isOpenRouterId(model),
	);
	if (malformed) {
		throw new Error(
			`--models takes openrouter:<vendor>/<model>, not "${malformed}".`,
		);
	}
	if (plan.budget === undefined) throw new Error(NO_BUDGET);
	const unpriced = unpricedProblem(plan.models, plan.runCost);
	if (unpriced) throw new Error(unpriced);
	const smallest = Math.min(
		...[...reservationsOf(jobsOf(plan), plan.runCost).values()].map(
			(usd) => usd ?? Number.POSITIVE_INFINITY,
		),
	);
	const budget = new Budget(plan.budget);
	if (!budget.admit({ id: "smallest", reservation: smallest })) {
		throw new Error(
			`--budget $${plan.budget} is below what one group of runs is held to cost, $${smallest.toFixed(4)} (one index of a model, brief and database: each of its sides).`,
		);
	}
	budget.release({ id: "smallest" });
	return budget;
}

/** Written when the runs of this invocation hold no secret; the workflow uploads only then. */
export const SECRET_SCAN_CLEAN = join(ROOT, ".tmp/secret-scan-clean");

/** What the budget left undone, said and counted in the step summary: whether there is any. */
async function reportBudget(
	{ stopped, notMade }: Made,
	budget: Budget,
): Promise<boolean> {
	if (stopped.length === 0 && notMade.length === 0) return false;
	const why = budget.halted ? ", ended by a reply with no cost" : "";
	const line = `Budget of $${budget.limit} ($${budget.spent.toFixed(4)} spent${why}): ${stopped.length} run(s) stopped by it, ${notMade.length} run(s) not made.`;
	console.error(
		[
			line,
			...stopped.map((label) => `stopped: ${label}`),
			...notMade.map((label) => `not made: ${label}`),
		].join("\n"),
	);
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) await appendFile(summary, `${line}\n`);
	return true;
}

async function main(): Promise<void> {
	let plan: Plan;
	let budget: Budget | undefined;
	try {
		plan = planOf(Bun.argv.slice(2));
		// a wrong AFORA_EVAL_VERSION stops the eval before any model is called
		aforaVersion();
		// and so does a missing budget, before the key is read
		if (!plan.dryRun) budget = budgetOfPlan(plan);
	} catch (error) {
		console.error(
			`${error instanceof Error ? error.message : error}\n${USAGE}`,
		);
		process.exit(2);
	}
	if (plan.dryRun) {
		const repairs = await serverRepairs();
		const build = `afora ${aforaVersion() ?? "unknown"}, commit ${checkoutCommit() ?? "unknown"}, repairs ${repairs ? "yes" : "no"}`;
		console.log(planText(plan, await rowsOf(plan), build));
		console.log("\nDry run: no model was called and nothing was written.");
		return;
	}
	const client = clientOrExit("eval", {
		models: plan.models,
		// budgetOfPlan asked for --run-cost: openrouter: models have no price
		openRouter: (key) =>
			openRouterClient(key, { failedCostUsd: plan.runCost as number }),
	});
	const stamp = stampOf();
	const jobs = jobsOf(plan);
	const { missing, stopped, notMade } = await makeRuns(
		client,
		plan,
		jobs,
		budget as Budget,
		stamp,
	);
	// what the runs wrote is uploaded as it is: it must not hold a key
	await rm(SECRET_SCAN_CLEAN, { force: true });
	const secrets = usedSecrets();
	if (secrets.length > 0) {
		const dirs = jobs.map((job) =>
			join(
				ROOT,
				job.side === "afora" ? "runs" : "baseline/runs",
				jobName(job, stamp),
			),
		);
		const leaks = await filesHolding(secrets, dirs);
		if (leaks.length > 0) {
			console.error(
				`An API key was found in ${leaks.length} file(s) the runs wrote; nothing is to be uploaded:\n${leaks.map((file) => file.slice(ROOT.length + 1)).join("\n")}`,
			);
			process.exit(3);
		}
		await mkdir(join(ROOT, ".tmp"), { recursive: true });
		await writeFile(SECRET_SCAN_CLEAN, `${jobs.length} runs\n`);
	}
	if (missing.length > 0) {
		console.error(
			`${missing.length} run(s) were left out after ${ATTEMPTS} API errors each; run them again to complete the sample:\n${missing.join("\n")}`,
		);
	}
	const made = { missing, stopped, notMade };
	const short = await reportBudget(made, budget as Budget);
	if (!plan.evaluate) {
		console.log("Done. Evaluate the runs with: bun run eval");
		if (short) process.exit(4);
		return;
	}
	console.log("Evaluating every run into eval/RESULTS.md...");
	const results = await writeResults();
	const asked = new Set(jobs.map((job) => jobName(job, stamp)));
	const mine = results.filter((r) => asked.has(r.run));
	for (const side of plan.sides) {
		const runs = mine.filter((r) => r.implementation === side);
		console.log(
			`${side}: ${runs.filter(holdsAll).length}/${runs.length} new runs hold every invariant.`,
		);
	}
	console.log(
		"Commit runs/, baseline/runs/ and eval/RESULTS.md together; see eval/RESULTS.md.",
	);
	if (short) process.exit(4);
}

if (import.meta.main) await main();
