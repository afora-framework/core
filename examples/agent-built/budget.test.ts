import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import {
	Budget,
	costOfResponse,
	MEASURED_MAXIMA,
	runReservation,
} from "./scripts/budget.ts";
import { makeRun, makeRuns } from "./scripts/eval.ts";
import { jobsOf, planOf } from "./scripts/plan.ts";

setDefaultTimeout(60_000);

const TMP = resolve(import.meta.dir, ".tmp", `budget-${process.pid}`);
afterAll(() => rm(TMP, { recursive: true, force: true }));

const SONNET = "claude-sonnet-5-5";
/** One response: 100,000 output tokens, $1 at sonnet's price. */
const DOLLAR = { input_tokens: 0, output_tokens: 100_000 };
/** A cent. */
const CENT = { input_tokens: 0, output_tokens: 1_000 };

type Client = Parameters<typeof makeRun>[0];

/** A client whose every response is `message`, or fails with `error` after reporting `message`. */
function fake(message: Record<string, unknown>, error?: Error) {
	const state = { requests: 0 };
	const client = {
		beta: {
			messages: {
				stream: () => {
					state.requests++;
					let listener: (event: unknown, snapshot: unknown) => void = () => {};
					return {
						on: (_: string, added: typeof listener) => {
							listener = added;
						},
						finalMessage: async () => {
							if (!error) return message;
							listener({}, message);
							throw error;
						},
					};
				},
			},
		},
	} as unknown as Client;
	return { client, state };
}

const end = (usage: object) => ({
	content: [{ type: "text", text: "Done." }],
	stop_reason: "end_turn",
	model: SONNET,
	usage,
});

/** A response that asks for a tool, so the run would go on. */
const more = (usage: object) => ({
	content: [{ type: "tool_use", id: "t", name: "list_files", input: {} }],
	stop_reason: "tool_use",
	model: SONNET,
	usage,
});

const job = {
	side: "baseline" as const,
	model: SONNET,
	brief: 2 as const,
	db: "memory" as const,
	index: 1,
};
const plan = { effort: "high" as const, maxTurns: 5 };

const runJson = async (dir: string) =>
	JSON.parse(await readFile(join(dir, "run.json"), "utf8"));

async function runCount(): Promise<number> {
	let count = 0;
	for (const parent of ["runs", "baseline/runs"]) {
		count += (await readdir(join(import.meta.dir, parent))).length;
	}
	return count;
}

async function script(
	args: readonly string[],
	env: Record<string, string> = {},
) {
	const inherited = { ...process.env };
	delete inherited.ANTHROPIC_API_KEY;
	delete inherited.ANTHROPIC_AUTH_TOKEN;
	delete inherited.AFORA_EVAL_BUDGET_USD;
	const child = Bun.spawn(["bun", "scripts/eval.ts", ...args], {
		cwd: import.meta.dir,
		env: { ...inherited, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { code: await child.exited, stdout, stderr };
}

/** Exit 2 naming `flag`, with a key file given and left unread, and no run made. */
async function refused(args: readonly string[], flag: string, env = {}) {
	const key = join(TMP, "key");
	await Bun.write(key, "not-a-key");
	const before = await runCount();
	const result = await script(args, { ANTHROPIC_API_KEY_FILE: key, ...env });
	expect(result.stderr).toContain(flag);
	expect(result.code).toBe(2);
	expect(existsSync(key)).toBe(true);
	expect(await runCount()).toBe(before);
}

describe("the budget of the evaluation", () => {
	test("a run without a budget does not start (#699)", async () => {
		await refused(["--runs", "1"], "--budget");
		await refused(["--runs", "1"], "--budget", { AFORA_EVAL_BUDGET_USD: "" });
	});

	test("a bad budget is refused (#699)", async () => {
		for (const bad of ["0", "-1", "1e999", "NaN", "ten", " "]) {
			await refused(["--runs", "1", `--budget=${bad}`], "--budget");
		}
		await refused(["--runs", "1"], "--budget", { AFORA_EVAL_BUDGET_USD: "0" });
		// below one group: the afora run and the baseline of one index
		await refused(["--models", SONNET, "--budget", "1.07"], "--budget");
		await refused(["--budget", "5", "--run-cost=0"], "--run-cost");
		// a model of unknown price has no reservation
		await refused(
			["--models", "claude-haiku-5-5", "--budget", "5"],
			"--run-cost",
		);
		await refused(
			["--models", "openrouter:vendor/model", "--budget", "5"],
			"--run-cost",
		);
	});

	test("a reservation is the highest recorded cost of its side, scaled by the output price (#699)", () => {
		expect(runReservation("afora", SONNET)).toBe(0.8698);
		expect(runReservation("baseline", SONNET)).toBe(0.2106);
		expect(runReservation("afora", "claude-opus-5-5")).toBe(2 * 0.8698);
		expect(runReservation("afora", "claude-haiku-5-5")).toBe(undefined);
		expect(runReservation("baseline", "claude-haiku-5-5", 0.4)).toBe(0.4);
		// a model the table does not have is charged at its highest rates
		expect(costOfResponse("claude-other", DOLLAR)).toBe(2);
		expect(costOfResponse(SONNET, DOLLAR)).toBe(1);
	});

	test("a group is admitted whole, while what is spent and held fits (#699)", () => {
		const budget = new Budget(3);
		const group = (id: string) => ({ id, reservation: 1.5 });
		expect(budget.admit(group("a"))).toBe(true);
		expect(budget.admit(group("b"))).toBe(true);
		expect(budget.admit(group("c"))).toBe(false);
		// what a group spends comes out of what it holds, not on top of it
		budget.of(group("a")).charge(1);
		expect(budget.spent).toBe(1);
		expect(budget.reserved).toBe(2);
		budget.release(group("a"));
		expect(budget.admit(group("c"))).toBe(false);
		budget.release(group("b"));
		expect(budget.admit(group("c"))).toBe(true);
		budget.charge(2);
		expect(budget.exhausted).toBe(true);
		expect(budget.admit({ id: "d", reservation: 0 })).toBe(false);
	});

	test("a run stops before the next request once the limit is spent (#699)", async () => {
		const root = join(TMP, "limit");
		const { client, state } = fake(more(DOLLAR));
		const budget = new Budget(2);
		const outcome = await makeRun(client, plan, job, "stop", budget, { root });
		expect(state.requests).toBe(2);
		expect(budget.spent).toBe(2);
		expect(outcome).toContain("stopped on budget");
		expect(await runJson(join(root, "baseline/runs/stop"))).toMatchObject({
			budgetStop: true,
			costUsd: 2,
		});
		// a run that never reaches the limit says nothing of it
		const done = fake(end(CENT));
		await makeRun(done.client, plan, job, "done", new Budget(2), { root });
		expect(
			(await runJson(join(root, "baseline/runs/done"))).budgetStop,
		).toBeUndefined();
		// with nothing left, no request is made at all
		const none = fake(end(CENT));
		await makeRun(none.client, plan, job, "none", budget, { root });
		expect(none.state.requests).toBe(0);
	});

	test("retried API errors are charged (#699)", async () => {
		const root = join(TMP, "retries");
		const down = new Anthropic.APIConnectionError({ message: "down" });
		const { client, state } = fake(end(DOLLAR), down);
		const budget = new Budget(10);
		expect(
			await makeRun(client, plan, job, "api", budget, {
				root,
				backoffMs: 1,
			}),
		).toBe(undefined);
		expect(state.requests).toBe(3);
		expect(budget.spent).toBe(3);
		// a failure that is not an API error is charged once
		const broken = fake(end(DOLLAR), new TypeError("broke"));
		await makeRun(broken.client, plan, job, "broken", budget, { root });
		expect(budget.spent).toBe(4);
	});

	test("a cut stream and a request with no event are charged the reservation of the run (#699)", async () => {
		const cut = new TypeError("cut");
		// the stream reported its input and about no output
		const partial = fake(end(CENT), cut);
		const budget = new Budget(10);
		await makeRun(partial.client, plan, job, "cut", budget, {
			root: join(TMP, "cut"),
		});
		expect(budget.spent).toBeCloseTo(MEASURED_MAXIMA.baseline);

		// no event at all
		const silent = {
			beta: {
				messages: {
					stream: () => ({
						on: () => {},
						finalMessage: async () => {
							throw new Anthropic.APIConnectionError({ message: "down" });
						},
					}),
				},
			},
		} as unknown as Client;
		const lost = new Budget(10);
		await makeRun(silent, plan, job, "silent", lost, {
			root: join(TMP, "silent"),
			backoffMs: 1,
		});
		expect(lost.spent).toBeCloseTo(3 * MEASURED_MAXIMA.baseline);

		// an unpriced model is held to --run-cost
		const unpriced = new Budget(10);
		await makeRun(
			fake(end(CENT), cut).client,
			{ ...plan, runCost: 2 },
			{ ...job, model: "claude-unpriced" },
			"unpriced",
			unpriced,
			{ root: join(TMP, "unpriced") },
		);
		expect(unpriced.spent).toBe(2);
	});

	test("a response cut by a tool input that did not parse is charged the reservation too (#699)", async () => {
		const unparsed = new Anthropic.AnthropicError(
			'Unable to parse tool parameter JSON from model. JSON: {"a": ',
		);
		const { client, state } = fake(more(CENT), unparsed);
		const budget = new Budget(10);
		await makeRun(client, plan, job, "unparsed", budget, {
			root: join(TMP, "unparsed"),
		});
		expect(state.requests).toBe(plan.maxTurns);
		expect(budget.spent).toBeCloseTo(plan.maxTurns * MEASURED_MAXIMA.baseline);
	});

	test("jobs of briefs 6 and later are ordered by index before side (#699)", () => {
		const order = (brief: number) =>
			jobsOf({
				...planOf(["--runs", "2"], {}),
				briefs: [brief as 2],
			}).map((j) => `${j.side}-${j.index}`);
		expect(order(2)).toEqual([
			"afora-1",
			"afora-2",
			"baseline-1",
			"baseline-2",
		]);
		expect(order(6)).toEqual([
			"afora-1",
			"baseline-1",
			"afora-2",
			"baseline-2",
		]);
	});

	test("a budget of one group admits no second request-making group (#699)", async () => {
		for (const parallel of ["1", "4"]) {
			const root = join(TMP, `groups-${parallel}`);
			const { client, state } = fake(end(CENT));
			const three = planOf(
				["--runs", "3", "--models", SONNET, "--parallel", parallel],
				{},
			);
			// one group: 0.8698 for the afora run and 0.2106 for its baseline
			const budget = new Budget(1.0804);
			const made = await makeRuns(
				client,
				three,
				jobsOf(three),
				budget,
				"stamp",
				{ root, log: () => {} },
			);
			expect(state.requests).toBe(2);
			expect(made.notMade.sort()).toEqual(
				[
					"baseline/runs/stamp-claude-sonnet-5-5-b2-memory-2",
					"baseline/runs/stamp-claude-sonnet-5-5-b2-memory-3",
					"runs/stamp-claude-sonnet-5-5-b2-memory-2",
					"runs/stamp-claude-sonnet-5-5-b2-memory-3",
				].sort(),
			);
			expect(made.stopped).toEqual([]);
			expect(await readdir(join(root, "runs"))).toEqual([
				"stamp-claude-sonnet-5-5-b2-memory-1",
			]);
		}
	});

	test("a group refused while others held the budget is made once they leave room (#699)", async () => {
		const root = join(TMP, "later");
		const { client, state } = fake(end(CENT));
		const two = planOf(["--runs", "2", "--models", SONNET], {});
		// one group and the cents the first one spends
		const made = await makeRuns(
			client,
			two,
			jobsOf(two),
			new Budget(1.11),
			"stamp",
			{ root, log: () => {} },
		);
		expect(made.notMade).toEqual([]);
		expect(state.requests).toBe(4);
	});

	test("--dry-run needs no budget and says what guarantees the whole plan (#699)", async () => {
		const { code, stdout } = await script([
			"--runs",
			"3",
			"--models",
			SONNET,
			"--dry-run",
		]);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"$3.25 is the budget that guarantees the whole plan",
		);
		expect(stdout).toContain("--budget");
		const unknown = await script([
			"--runs",
			"1",
			"--models",
			"claude-haiku-5-5",
			"--dry-run",
		]);
		expect(unknown.code).toBe(0);
		expect(unknown.stdout).toContain("--run-cost");
	});

	test("the other scripts that call a model exit 2 with a key set and no budget (#699)", async () => {
		for (const name of ["build-with-agent", "build-baseline"]) {
			for (const [args, flag] of [
				[["--runs", "1"], "--budget"],
				[["--budget", "0"], "--budget"],
				[["--budget", "5", "--model", "openrouter:vendor/model"], "openrouter"],
				[["--budget", "5", "--model", "claude-haiku-5-5"], "--run-cost"],
			] as const) {
				const before = await runCount();
				const env: Record<string, string | undefined> = {
					...process.env,
					ANTHROPIC_API_KEY: "not-a-key",
				};
				delete env.AFORA_EVAL_BUDGET_USD;
				delete env.AFORA_EVAL_MODEL;
				const child = Bun.spawn(["bun", `scripts/${name}.ts`, ...args], {
					cwd: import.meta.dir,
					env,
					stderr: "pipe",
				});
				const stderr = await new Response(child.stderr).text();
				expect(stderr).toContain(flag);
				expect(await child.exited).toBe(2);
				expect(await runCount()).toBe(before);
			}
		}
	});
});
