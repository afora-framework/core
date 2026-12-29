import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Budget } from "./scripts/budget.ts";
import {
	clientOrExit,
	takeCredentials,
	usedSecrets,
} from "./scripts/claude.ts";
import { filesHolding, makeRun, makeRuns } from "./scripts/eval.ts";
import { NoProviderCost, openRouterClient } from "./scripts/openrouter.ts";
import { jobsOf, planOf } from "./scripts/plan.ts";

setDefaultTimeout(60_000);

const TMP = resolve(import.meta.dir, ".tmp", `openrouter-${process.pid}`);
afterAll(() => rm(TMP, { recursive: true, force: true }));

const KEY = "sk-or-fake-0123456789";
const MODEL = "openrouter:vendor/model-1";
const RUN_COST = 0.5;

type Client = Parameters<typeof makeRun>[0];
type Body = Record<string, unknown> & {
	messages: Record<string, unknown>[];
};

const APP = 'export default { fetch: () => new Response("ok") };\n';

/** A reply of the chat completions API. */
function reply(
	message: Record<string, unknown>,
	usage: object | undefined = {
		prompt_tokens: 100,
		completion_tokens: 10,
		cost: 0.01,
	},
): Response {
	return Response.json({
		model: "vendor/model-1",
		choices: [
			{
				finish_reason: message.tool_calls ? "tool_calls" : "stop",
				message: { role: "assistant", ...message },
			},
		],
		usage,
	});
}

const writeApp = (content = APP) => ({
	content: null,
	reasoning_details: [
		{ type: "reasoning.encrypted", data: "held", id: "r", index: 0 },
	],
	tool_calls: [
		{
			id: "call-1",
			type: "function",
			function: {
				name: "write_file",
				arguments: JSON.stringify({ path: "app.ts", content }),
			},
		},
	],
});

const done = { content: "Done." };

/** A client over a fake `fetch` that gives `replies` in turn, then fails. */
function fake(...replies: (Response | Error)[]) {
	const sent: { url: string; init: RequestInit; body: Body }[] = [];
	const client = openRouterClient(KEY, {
		failedCostUsd: RUN_COST,
		fetch: async (url, init) => {
			sent.push({ url, init, body: JSON.parse(init.body as string) });
			const next = replies.shift() ?? new Error(`no network: ${KEY}`);
			if (next instanceof Error) throw next;
			return next;
		},
	});
	return { client, sent };
}

const job = {
	side: "baseline" as const,
	model: MODEL,
	brief: 2 as const,
	db: "memory" as const,
	index: 1,
};
const plan = { effort: "high" as const, maxTurns: 5 };

const make = (client: Client, name: string, budget: Budget) =>
	makeRun(client, plan, job, name, budget, { root: TMP, backoffMs: 1 });

const dirOf = (name: string) => join(TMP, "baseline/runs", name);
const read = (name: string, file: string) =>
	readFile(join(dirOf(name), file), "utf8");
const json = async (name: string, file: string) =>
	JSON.parse(await read(name, file));

describe("the second provider", () => {
	test("a two-turn tool run writes the same files as an Anthropic one (#699)", async () => {
		const usage = { input_tokens: 100, output_tokens: 10 };
		const messages = [
			{
				content: [
					{
						type: "tool_use",
						id: "call-1",
						name: "write_file",
						input: { path: "app.ts", content: APP },
					},
				],
				stop_reason: "tool_use",
				model: "claude-sonnet-5-5",
				usage,
			},
			{
				content: [{ type: "text", text: "Done." }],
				stop_reason: "end_turn",
				model: "claude-sonnet-5-5",
				usage,
			},
		];
		const anthropic = {
			beta: {
				messages: {
					stream: () => ({ finalMessage: async () => messages.shift() }),
				},
			},
		} as unknown as Client;
		await makeRun(
			anthropic,
			plan,
			{ ...job, model: "claude-sonnet-5-5" },
			"claude",
			new Budget(10),
			{ root: TMP },
		);
		const { client } = fake(reply(writeApp()), reply(done));
		await make(client, "other", new Budget(10));

		for (const file of ["app.ts", "tool-calls.json"]) {
			expect(await read("other", file)).toBe(await read("claude", file));
		}
		expect((await readdir(dirOf("other"))).sort()).toEqual(
			(await readdir(dirOf("claude"))).sort(),
		);
		expect((await json("other", "run.json")).stop).toBe("end_turn");
	});

	test("the request names the model and takes no provider that keeps data; the same input goes back, with its reasoning (#699)", async () => {
		const { client, sent } = fake(reply(writeApp()), reply(done));
		await make(client, "request", new Budget(10));
		const [first, second] = sent;
		expect(first?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
		expect(first?.init.headers).toMatchObject({
			authorization: `Bearer ${KEY}`,
		});
		expect(first?.body).toMatchObject({
			models: ["vendor/model-1"],
			provider: { require_parameters: true, data_collection: "deny" },
			max_tokens: 64000,
		});
		expect(first?.body.thinking).toBeUndefined();
		expect(first?.body.messages.map(({ role }) => role)).toEqual([
			"system",
			"user",
		]);
		const [, , assistant, result] = second?.body.messages ?? [];
		expect(assistant).toMatchObject({
			role: "assistant",
			tool_calls: writeApp().tool_calls,
			reasoning_details: writeApp().reasoning_details,
		});
		expect(result).toMatchObject({ role: "tool", tool_call_id: "call-1" });
	});

	test("the cost the provider reports is what is charged and recorded (#699)", async () => {
		const usage = (cost: number) => ({
			prompt_tokens: 100,
			completion_tokens: 10,
			cost,
		});
		const { client } = fake(
			reply(writeApp(), usage(0.02)),
			reply(done, usage(0.03)),
		);
		const budget = new Budget(10);
		await make(client, "cost", budget);
		expect(budget.spent).toBeCloseTo(0.05);
		expect(await json("cost", "run.json")).toMatchObject({
			provider: "openrouter",
			costSource: "provider",
			effort: "provider-default",
			model: MODEL,
			costUsd: 0.05,
		});
		expect((await json("cost", "usage.json")).unpricedModels).toBeUndefined();
	});

	test("a reply without a cost is charged the reservation and ends the evaluation (#699)", async () => {
		const { client, sent } = fake(
			reply(writeApp(), { prompt_tokens: 100, completion_tokens: 10 }),
			reply(done),
		);
		const budget = new Budget(10);
		const full = planOf([
			"--runs=2",
			`--models=${MODEL}`,
			"--briefs=2",
			"--sides=baseline",
			"--parallel=1",
			"--budget=10",
			`--run-cost=${RUN_COST}`,
		]);
		const made = await makeRuns(client, full, jobsOf(full), budget, "s", {
			root: TMP,
			log: () => {},
		});
		expect(sent.length).toBe(1);
		expect(budget.spent).toBe(RUN_COST);
		expect(budget.halted).toBe(true);
		expect(made.stopped.length).toBe(1);
		expect(made.notMade.length).toBe(1);
		const [name = ""] = made.stopped.map((label) => label.split("/").at(-1));
		const run = await json(name, "run.json");
		expect(run).toMatchObject({ stop: "budget", budgetStop: true });
		expect(run.error).toBeUndefined();
		await expect(
			make(fake(reply(done, {})).client, "none", new Budget(10)),
		).rejects.toBeInstanceOf(NoProviderCost);
	});

	test("a timeout, a failed request and a retry are charged (#699)", async () => {
		// the network fails: three attempts of the run
		const lost = fake();
		const budget = new Budget(10);
		expect(await make(lost.client, "lost", budget)).toBeUndefined();
		expect(lost.sent.length).toBe(3);
		expect(budget.spent).toBeCloseTo(3 * RUN_COST);

		// no answer within the timeout
		let asked = 0;
		const slow = openRouterClient(KEY, {
			failedCostUsd: RUN_COST,
			timeoutMs: 5,
			fetch: () => {
				asked++;
				return new Promise(() => {});
			},
		});
		const timed = new Budget(1);
		await make(slow, "slow", timed);
		expect(timed.spent).toBeCloseTo(2 * RUN_COST);
		// the budget is spent: the third attempt asks nothing
		expect(asked).toBe(2);

		// a 503 asked again, then a reply
		const again = new Response("{}", {
			status: 503,
			headers: { "retry-after": "0" },
		});
		const retried = new Budget(10);
		await make(fake(again, reply(done)).client, "again", retried);
		expect(retried.spent).toBeCloseTo(RUN_COST + 0.01);
		expect((await json("again", "run.json")).costUsd).toBeCloseTo(
			RUN_COST + 0.01,
		);
	});

	test("arguments that are not JSON run no tool and are counted (#699)", async () => {
		const broken = writeApp();
		Object.assign(broken.tool_calls[0]?.function ?? {}, {
			arguments: '{"path": "app.ts", ',
		});
		const { client, sent } = fake(reply(broken), reply(done));
		await make(client, "unread", new Budget(10));
		expect(existsSync(join(dirOf("unread"), "app.ts"))).toBe(false);
		expect((await json("unread", "run.json")).unparsedInputs).toBe(1);
		expect(sent[1]?.body.messages.at(-1)).toMatchObject({
			role: "tool",
			content: expect.stringContaining("not a JSON object"),
		});
	});

	test("both keys leave the environment, their files are removed, and both are looked for (#699)", async () => {
		const env: Record<string, string> = {
			ANTHROPIC_API_KEY: "sk-ant-fake",
			ANTHROPIC_API_KEY_FILE: join(TMP, "anthropic-key"),
			OPENROUTER_API_KEY_FILE: join(TMP, "openrouter-key"),
			OPENROUTER_OTHER: "x",
			PATH: "/bin",
		};
		await Bun.write(join(TMP, "anthropic-key"), "sk-ant-file\n");
		await Bun.write(join(TMP, "openrouter-key"), `${KEY}\n`);
		expect(takeCredentials(env)).toEqual({
			apiKey: "sk-ant-fake",
			openRouterKey: KEY,
		});
		expect(env).toEqual({ PATH: "/bin" });
		expect(existsSync(join(TMP, "anthropic-key"))).toBe(false);
		expect(existsSync(join(TMP, "openrouter-key"))).toBe(false);

		const before = { ...process.env };
		try {
			delete process.env.ANTHROPIC_API_KEY;
			delete process.env.ANTHROPIC_AUTH_TOKEN;
			process.env.OPENROUTER_API_KEY = KEY;
			const given: string[] = [];
			const openRouter = (key: string) => {
				given.push(key);
				return fake().client;
			};
			// openrouter: models only: no Anthropic key is asked for
			clientOrExit("test", { models: [MODEL], openRouter });
			expect(given).toEqual([KEY]);
			expect(usedSecrets()).toEqual([KEY]);
			expect(process.env.OPENROUTER_API_KEY).toBeUndefined();

			process.env.ANTHROPIC_API_KEY = "sk-ant-fake";
			process.env.OPENROUTER_API_KEY = KEY;
			clientOrExit("test", {
				models: [MODEL, "claude-sonnet-5-5"],
				openRouter,
			});
			expect(usedSecrets()).toEqual(["sk-ant-fake", KEY]);
		} finally {
			Object.assign(process.env, before);
		}
	});

	test("the key is in nothing a run writes nor in an error; one a model writes is found (#699)", async () => {
		const clean = fake(reply(writeApp()), reply(done));
		await make(clean.client, "clean", new Budget(10));
		// the message of the failed fetch holds the key: none of it is kept
		const failed = fake(reply(writeApp()));
		const logged: string[] = [];
		const error = console.error;
		console.error = (line: string) => logged.push(line);
		try {
			await makeRuns(
				failed.client,
				planOf([
					"--runs=1",
					`--models=${MODEL}`,
					"--sides=baseline",
					"--budget=10",
					"--run-cost=0.5",
				]),
				[job],
				new Budget(10),
				"key",
				{ root: TMP, backoffMs: 1, log: (line) => logged.push(line) },
			);
		} finally {
			console.error = error;
		}
		expect(logged.join("\n")).toContain("network");
		expect(logged.join("\n")).not.toContain(KEY);
		expect(await filesHolding([KEY], [dirOf("clean")])).toEqual([]);

		// the negative control: a run that holds the key is found
		const leaked = fake(reply(writeApp(`// ${KEY}\n`)), reply(done));
		await make(leaked.client, "leaked", new Budget(10));
		expect(
			await filesHolding(["sk-ant-absent", KEY], [dirOf("leaked")]),
		).toContain(join(dirOf("leaked"), "app.ts"));
	});

	test("eval.ts asks for the key and the run cost of an openrouter: model before any run (#699)", async () => {
		const env = Object.fromEntries(
			Object.entries(process.env).filter(
				([name]) => !/^(ANTHROPIC_|OPENROUTER_|AFORA_EVAL_BUDGET)/.test(name),
			),
		);
		const script = async (...args: string[]) => {
			const child = Bun.spawn(["bun", "scripts/eval.ts", "--runs=1", ...args], {
				cwd: import.meta.dir,
				env,
				stdout: "pipe",
				stderr: "pipe",
			});
			const stderr = await new Response(child.stderr).text();
			return { code: await child.exited, stderr };
		};
		const [noCost, malformed, noKey] = await Promise.all([
			script(`--models=${MODEL}`, "--budget=5"),
			script("--models=openrouter:model", "--budget=5", "--run-cost=1"),
			script(`--models=${MODEL}`, "--budget=5", "--run-cost=1"),
		]);
		expect(noCost.code).toBe(2);
		expect(noCost.stderr).toContain("--run-cost");
		expect(malformed.code).toBe(2);
		expect(malformed.stderr).toContain("--models");
		expect(noKey.code).toBe(1);
		expect(noKey.stderr).toContain("OPENROUTER_API_KEY");
		expect(noKey.stderr).not.toContain("ANTHROPIC_API_KEY");
	});
});
