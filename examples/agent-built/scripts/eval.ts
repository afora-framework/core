/**
 * The scripted evaluation: N runs per side (afora, baseline), per model, per
 * brief and per database, made with the Claude API, then every run evaluated
 * into eval/RESULTS.md.
 *
 *   bun scripts/eval.ts --runs 20 --models claude-opus-5-5,claude-sonnet-5-5 --briefs 2,3 [--db sqlite]
 *   bun scripts/eval.ts ... --dry-run    # prints the plan and a token estimate, calls nothing
 *
 * Without ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN) it exits 1 before any
 * run, unless --dry-run. A run that hits an API error is retried from scratch
 * (its directory removed) up to 3 times, then left out and reported; a run
 * that fails for any other reason, or ends without a working app, stays and
 * fails the evaluation.
 */
import { existsSync } from "node:fs";
import {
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
import { tableOf, upsertOfDraft } from "../eval/contract.ts";
import { CURRENT_HARNESS } from "../eval/harness.ts";
import { holdsAll, writeResults } from "../eval/run.ts";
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
	serverRepairs,
	stampOf,
	transcriptSha256,
	usageFields,
	usedSecret,
} from "./claude.ts";
import { codeModeOf } from "./code-mode.ts";
import { connectMcp } from "./mcp.ts";
import {
	baselineAnswerChars,
	baselineTurns,
	codeTurns,
	estimateRun,
	type Job,
	jobName,
	jobsOf,
	type Plan,
	type PlanRow,
	planOf,
	planText,
	REFERENCE,
	type RunShape,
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
					runs: plan.runs * plan.models.length,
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

/** Whether an error comes from the Claude API (or the network on the way to it). */
export const isApiError = (error: unknown): boolean =>
	error instanceof Anthropic.APIError;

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

/**
 * Makes one run. An API error (the API answered with an error, or could not
 * be reached) starts it again from scratch, up to ATTEMPTS times, then the
 * run is left out (undefined). Any other failure keeps the run, with the
 * error in its run.json: it is a run that failed, counted as failing every
 * invariant, not one to make again.
 */
export async function makeRun(
	client: Anthropic,
	plan: Pick<Plan, "effort" | "maxTurns"> & Partial<Pick<Plan, "context">>,
	job: Job,
	name: string,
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
 * The files under `dirs` that hold `secret`, by path: what the workflow is
 * about to upload, looked at before it does. The secret is never printed.
 */
export async function filesHolding(
	secret: string,
	dirs: readonly string[],
): Promise<string[]> {
	const needle = Buffer.from(secret);
	const found: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile() && (await readFile(full)).includes(needle))
				found.push(full);
		}
	};
	for (const dir of dirs) if (existsSync(dir)) await walk(dir);
	return found.sort();
}

/** Written when the runs of this invocation hold no secret; the workflow uploads only then. */
export const SECRET_SCAN_CLEAN = join(ROOT, ".tmp/secret-scan-clean");

async function main(): Promise<void> {
	let plan: Plan;
	try {
		plan = planOf(Bun.argv.slice(2));
		// a wrong AFORA_EVAL_VERSION stops the eval before any model is called
		aforaVersion();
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
	const client = clientOrExit("eval");
	const stamp = stampOf();
	const jobs = jobsOf(plan);
	const missing: string[] = [];
	let next = 0;
	let done = 0;
	const worker = async () => {
		while (next < jobs.length) {
			const job = jobs[next++] as Job;
			const name = jobName(job, stamp);
			const label = `${job.side === "afora" ? "runs" : "baseline/runs"}/${name}`;
			console.log(`${label}: started`);
			const outcome = await makeRun(client, plan, job, name);
			done++;
			if (outcome === undefined) missing.push(label);
			console.log(
				`[${done}/${jobs.length}] ${label}: ${outcome ?? "left out after API errors"}`,
			);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(plan.parallel, jobs.length) }, worker),
	);
	// what the runs wrote is uploaded as it is: it must not hold the key
	await rm(SECRET_SCAN_CLEAN, { force: true });
	const secret = usedSecret();
	if (secret) {
		const dirs = jobs.map((job) =>
			join(
				ROOT,
				job.side === "afora" ? "runs" : "baseline/runs",
				jobName(job, stamp),
			),
		);
		const leaks = await filesHolding(secret, dirs);
		if (leaks.length > 0) {
			console.error(
				`The API key was found in ${leaks.length} file(s) the runs wrote; nothing is to be uploaded:\n${leaks.map((file) => file.slice(ROOT.length + 1)).join("\n")}`,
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
	if (!plan.evaluate) {
		console.log("Done. Evaluate the runs with: bun run eval");
		return;
	}
	console.log("Evaluating every run into eval/RESULTS.md...");
	const results = await writeResults();
	const made = new Set(jobs.map((job) => jobName(job, stamp)));
	const mine = results.filter((r) => made.has(r.run));
	for (const side of plan.sides) {
		const runs = mine.filter((r) => r.implementation === side);
		console.log(
			`${side}: ${runs.filter(holdsAll).length}/${runs.length} new runs hold every invariant.`,
		);
	}
	console.log(
		"Commit runs/, baseline/runs/ and eval/RESULTS.md together; see eval/RESULTS.md.",
	);
}

if (import.meta.main) await main();
