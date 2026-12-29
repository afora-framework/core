/**
 * Code mode in the evaluation (`--context code`), end to end without the
 * API: a scripted model sends execute_code, its code runs in workerd and
 * calls the tools, and the run is replayed and evaluated as any other.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { toTypeScript } from "@afora/mcp";
import {
	evaluateAfora,
	holdsAll,
	type RunResult,
	resultsMarkdown,
} from "./eval/run.ts";
import { Budget } from "./scripts/budget.ts";
import {
	buildAgentRun,
	codeTools,
	systemPrompt,
} from "./scripts/build-with-agent.ts";
import {
	causeOf,
	codeModeOf,
	startWorkerd,
	type Workerd,
} from "./scripts/code-mode.ts";
import { makeRun } from "./scripts/eval.ts";
import { connectMcp, type RecordedCall } from "./scripts/mcp.ts";
import {
	CALLS_PER_EXECUTION,
	codeTurns,
	planOf,
	planText,
} from "./scripts/plan.ts";
import { agentInstructions } from "./scripts/prompts.ts";
import { readCalls } from "./scripts/replay.ts";
import { usageReport } from "./scripts/usage.ts";

const SONNET = "claude-sonnet-5-5";
const ROOT = resolve(".tmp/test-code-mode");

const usage = (output: number, input: number) => ({
	input_tokens: input,
	output_tokens: output,
	cache_creation_input_tokens: 0,
	cache_read_input_tokens: 0,
});

/** A client whose model sends execute_code with each of `codes`, in turn, then ends. */
function scriptedModel(codes: readonly string[]) {
	let request = 0;
	const client = {
		beta: {
			messages: {
				stream: () => {
					const index = request++;
					const code = codes[index];
					return {
						finalMessage: async () =>
							code === undefined
								? {
										content: [{ type: "text", text: "Done." }],
										stop_reason: "end_turn",
										usage: usage(10, 2_000 + index * 500),
										model: SONNET,
									}
								: {
										content: [
											{
												type: "tool_use",
												id: `code-${index + 1}`,
												name: "execute_code",
												input: { code },
											},
										],
										stop_reason: "tool_use",
										usage: usage(400, 2_000 + index * 500),
										model: SONNET,
									},
					};
				},
			},
		},
	};
	return client as unknown as Parameters<typeof makeRun>[0];
}

/** The calls of runs/claude-code-2, the reference afora run, without its resource reads. */
async function referenceCalls() {
	return (await readCalls("runs/claude-code-2/tool-calls.json")).filter(
		(call): call is Extract<RecordedCall, { tool: string }> => "tool" in call,
	);
}

/** Code that makes the calls of the reference run, in order, then validates. */
async function referenceCode(): Promise<string> {
	const calls = (await referenceCalls()).map((call) => ({
		tool: call.tool,
		arguments:
			call.tool === "afora_generate"
				? { ...call.arguments, typecheck: false }
				: call.arguments,
	}));
	return `const calls = ${JSON.stringify(calls)};
const tools = { afora_catalog, afora_spec_write, afora_spec_upsert, afora_spec_validate, afora_generate };
for (const call of calls) await tools[call.tool](call.arguments);
const { valid } = await afora_spec_validate({});
return { valid, calls: calls.length };`;
}

beforeAll(async () => {
	await rm(ROOT, { recursive: true, force: true });
	await mkdir(ROOT, { recursive: true });
});
afterAll(async () => {
	await rm(ROOT, { recursive: true, force: true });
});

describe("a code mode run", () => {
	test("builds the brief through execute_code on workerd, records the calls of its code, and is replayed and evaluated as any run", async () => {
		const reference = await referenceCalls();
		const outcome = await makeRun(
			scriptedModel([await referenceCode()]),
			{ effort: "high", maxTurns: 5, context: "code" },
			{ side: "afora", model: SONNET, brief: 2, db: "memory", index: 1 },
			"code-ok",
			new Budget(100),
			{ root: ROOT, backoffMs: 1 },
		);
		const dir = join(ROOT, "runs/code-ok");
		expect(outcome).toBe(
			`${reference.length + 1} tool calls in 2 turns, stopped on end_turn`,
		);

		// tool-calls.json: the calls the code made, in order, never execute_code
		const calls = await readCalls(join(dir, "tool-calls.json"));
		expect(calls).toHaveLength(reference.length + 1);
		expect(
			calls.map((call) => ("tool" in call ? call.tool : call.resource)),
		).toEqual([...reference.map((call) => call.tool), "afora_spec_validate"]);
		for (const call of calls) {
			expect(call).toMatchObject({ via: "execute_code", isError: false });
		}

		// usage.json: execute_code priced as a call, the calls of its code counted apart
		const report = JSON.parse(await readFile(join(dir, "usage.json"), "utf8"));
		expect(report.calls).toHaveLength(1);
		expect(report.calls[0]).toMatchObject({
			tool: "execute_code",
			request: 1,
			outputTokens: 400,
			innerCalls: reference.length + 1,
		});
		expect(report.innerCalls).toBe(reference.length + 1);

		// run.json: the context, what the executions did, and no failure
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json).toMatchObject({
			context: "code",
			stop: "end_turn",
			codeMode: {
				executions: 1,
				innerCalls: reference.length + 1,
				problems: {},
			},
			usage: { requests: 2 },
		});
		expect(json).not.toHaveProperty("error");
		const prompts = await readFile(join(dir, "prompts.md"), "utf8");
		expect(prompts).toContain("## Tool execute_code");
		expect(prompts).toContain("export declare function afora_spec_upsert(");

		// the replay makes the same calls, without the code, and the app holds every invariant
		const result = await evaluateAfora("code-ok", { root: ROOT });
		expect(result.error).toBeUndefined();
		expect(result.context).toBe("code");
		expect(holdsAll(result)).toBe(true);
		expect(result.modelCalls).toBe(2);
		expect(result.toolCalls).toBe(reference.length + 1);
		expect(result.codeModeProblems).toBe(0);
	}, 180_000);

	test("that never writes a valid spec fails while it is made, with the cause, and counts its code mode problems", async () => {
		const outcome = await makeRun(
			scriptedModel([
				`await afora_catalog({ section: "index" }); throw new Error("no spec today");`,
				"return await afora_spec_validate({});",
			]),
			{ effort: "high", maxTurns: 5, context: "code" },
			{ side: "afora", model: SONNET, brief: 2, db: "memory", index: 1 },
			"code-fails",
			new Budget(100),
			{ root: ROOT, backoffMs: 1 },
		);
		expect(outcome).toBe("2 tool calls in 3 turns, stopped on end_turn");
		const dir = join(ROOT, "runs/code-fails");
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json.codeMode).toEqual({
			executions: 2,
			innerCalls: 2,
			problems: { "urn:afora:code-mode:error": 2 },
		});
		expect(json.error).toStartWith(
			"The code mode run wrote no valid spec (cause: code:",
		);
		const calls = await readCalls(join(dir, "tool-calls.json"));
		expect(calls).toEqual([
			{
				tool: "afora_catalog",
				arguments: { section: "index" },
				isError: false,
				via: "execute_code",
			},
			{
				tool: "afora_spec_validate",
				arguments: {},
				isError: true,
				via: "execute_code",
			},
		]);
		const result = await evaluateAfora("code-fails", { root: ROOT });
		expect(result.error).toStartWith(
			"The run failed while it was made: The code mode run wrote no valid spec (cause: code:",
		);
		expect(result.codeModeProblems).toBe(2);
		expect(holdsAll(result)).toBe(false);
	}, 60_000);

	test("an executor that fails is the cause, apart from the code and the limits", async () => {
		const failing: Workerd = {
			executor: {
				run: async () => ({
					ok: false,
					problem: {
						kind: "error",
						message: "The executor failed: workerd exited (1).",
					},
				}),
			},
			command: [],
			close: async () => {},
		};
		const dir = join(ROOT, "runs/code-executor");
		await buildAgentRun(
			scriptedModel(["return 1;"]),
			{
				options: { model: SONNET, effort: "high" },
				brief: 2,
				db: "memory",
				maxTurns: 5,
				context: "code",
				budget: new Budget(100),
			},
			dir,
			{ start: async () => failing },
		);
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json.error).toBe(
			"The code mode run wrote no valid spec (cause: executor: The executor failed: workerd exited (1).).",
		);
		expect(json.codeMode.problems).toEqual({ "urn:afora:code-mode:error": 1 });
		expect(causeOf({ type: "urn:afora:code-mode:calls" })).toBe("limit");
		expect(causeOf({ type: "urn:afora:code-mode:time" })).toBe("limit");
		expect(causeOf({ type: "urn:afora:code-mode:result" })).toBe("limit");
		expect(causeOf({ type: "urn:afora:code-mode:error", detail: "boom" })).toBe(
			"code",
		);
		expect(causeOf(undefined)).toBe("none");
	}, 60_000);
});

describe("execute_code over the afora MCP server", () => {
	let workerd: Workerd;
	beforeAll(async () => {
		workerd = await startWorkerd({ user: "" });
	});
	afterAll(async () => {
		await workerd?.close();
	});

	test("reaches a call limit as a limit, and records only the calls that reached a tool", async () => {
		const dir = join(ROOT, "limit");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		const recorded: RecordedCall[] = [];
		try {
			const code = await codeModeOf(
				mcp,
				workerd.executor,
				(call) => recorded.push(call),
				{ calls: 2 },
			);
			const result = await code.run({
				code: `for (let i = 0; i < 5; i++) await afora_catalog({ section: "index" }); return 1;`,
			});
			expect(result.isError).toBe(true);
			const problem = JSON.parse(result.content[0]?.text ?? "{}");
			expect(problem.type).toBe("urn:afora:code-mode:calls");
			expect(causeOf(problem)).toBe("limit");
			expect(recorded).toHaveLength(2);
		} finally {
			await mcp.close();
		}
	}, 60_000);

	test("an execution that never ends does not stall the next one: its workerd is replaced", async () => {
		const dir = join(ROOT, "loop");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		const own = await startWorkerd({ user: "" });
		try {
			const code = await codeModeOf(mcp, own.executor, () => {}, {
				timeMs: 1_000,
			});
			const looped = await code.run({ code: "while (true) {}" });
			expect(JSON.parse(looped.content[0]?.text ?? "{}").type).toBe(
				"urn:afora:code-mode:time",
			);
			const next = await code.run({ code: "return 1 + 1;" });
			expect(next.isError).toBeFalsy();
			expect(next.content[0]?.text).toContain("2");
		} finally {
			await own.close();
			await mcp.close();
		}
	}, 60_000);

	test("does not take another workerd on its port for its own", async () => {
		const dir = join(ROOT, "port");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		const first = await startWorkerd({ user: "" });
		try {
			const config = await readFile(first.command.at(-1) ?? "", "utf8");
			const port = Number(
				/address = "127\.0\.0\.1:(\d+)", http = \(\), service/.exec(
					config,
				)?.[1],
			);
			expect(port).toBeGreaterThan(0);
			// a second workerd given the same port cannot bind it, and the first
			// one answers /health with its own nonce: the second does not start
			await expect(
				startWorkerd({ user: "", port, startTimeoutMs: 5_000 }),
			).rejects.toThrow("workerd did not start");
			const code = await codeModeOf(mcp, first.executor, () => {});
			const result = await code.run({ code: "return 40 + 2;" });
			expect(result.content[0]?.text).toContain("42");
		} finally {
			await first.close();
			await mcp.close();
		}
	}, 60_000);

	test("gives the code the text of a tool that fails, and records the call (#451)", async () => {
		const dir = join(ROOT, "failure");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		const recorded: RecordedCall[] = [];
		try {
			const code = await codeModeOf(mcp, workerd.executor, (call) =>
				recorded.push(call),
			);
			const result = await code.run({
				code: `try { await afora_spec_validate({}); } catch (error) { return error.problem; }`,
			});
			expect(JSON.parse(result.content[0]?.text ?? "")).toMatchObject({
				status: 400,
				detail: "There is no afora.json to validate; pass `spec`.",
			});
			expect(recorded).toEqual([
				{
					tool: "afora_spec_validate",
					arguments: {},
					isError: true,
					via: "execute_code",
				},
			]);
		} finally {
			await mcp.close();
		}
	}, 60_000);

	test("declares the tools as the server lists them (#450)", async () => {
		const dir = join(ROOT, "declarations");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		try {
			const code = await codeModeOf(mcp, workerd.executor, () => {});
			const { tools } = await mcp.client.listTools();
			expect(code.declarations.startsWith(toTypeScript(tools))).toBe(true);
		} finally {
			await mcp.close();
		}
	});

	test("its prompt is the lean one with execute_code as the way to the tools, and its one tool declares the tools", async () => {
		const dir = join(ROOT, "prompt");
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		try {
			const code = await systemPrompt(mcp, "memory", 2, "code");
			expect(code).toContain('<resource uri="afora://spec/guide">');
			expect(code).not.toContain('<resource uri="afora://catalog">');
			expect(code).toContain(
				"only through the one tool you are given, execute_code",
			);
			expect(code).not.toContain(
				"only through the afora MCP tools you are given",
			);
			expect(agentInstructions("memory", 2, { code: true })).toBe(
				code.slice(0, code.indexOf("\n\n<resource")),
			);
			const toolset = await codeTools(mcp, async () => workerd);
			expect(toolset.tools.map((tool) => tool.name)).toEqual(["execute_code"]);
			expect(toolset.tools[0]?.description).toContain(
				"export declare function afora_spec_write(",
			);
		} finally {
			await mcp.close();
		}
	});
});

describe("the plan and the results of code mode runs", () => {
	test("--dry-run takes --context code and estimates it from the reference run, its calls grouped by execution", () => {
		const plan = planOf(["--context", "code", "--sides", "afora"], {});
		expect(plan.context).toBe("code");
		const turns = [
			{ call: 100, result: 1_000 },
			{ call: 200, result: 2_000 },
			{ call: 300, result: 3_000 },
			{ call: 400, result: 4_000 },
		];
		expect(codeTurns(turns)).toEqual([
			{ call: 900, result: 6_000 },
			{ call: 700, result: 4_000 },
		]);
		expect(CALLS_PER_EXECUTION).toBe(3);
		const text = planText(plan, []);
		expect(text).toContain(
			"context  code (afora runs: the guide in the system prompt, and execute_code as the one tool)",
		);
		expect(text).toContain(
			"In code mode, an afora run is assumed to make the same calls",
		);
		expect(() => planOf(["--context", "tiny"], {})).toThrow(
			"full, lean, code, cold or contract",
		);
	});

	test("code runs get their own row, with the model calls, the tool calls and the code mode problems", () => {
		const run = (
			index: number,
			context: "lean" | "code",
			extra: Partial<RunResult>,
		): RunResult => ({
			implementation: "afora",
			run: `c-${index}`,
			brief: 2,
			db: "memory",
			model: "m",
			effort: "high",
			scripted: true,
			checksVersion: 2,
			checks: [],
			passed: {},
			aforaVersion: "27.1.0-rc.1",
			context,
			...extra,
		});
		const markdown = resultsMarkdown([
			run(1, "lean", { modelCalls: 30, toolCalls: 29 }),
			run(2, "code", { modelCalls: 6, toolCalls: 40, codeModeProblems: 1 }),
			run(3, "code", { modelCalls: 8, toolCalls: 30, codeModeProblems: 0 }),
		]);
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | code | 27.1.0-rc.1 | 2 |",
		);
		expect(markdown).toMatch(
			/\| m \| high \| 2 \| 1 \| 2 \| memory \| afora \| code \| 27\.1\.0-rc\.1 \| 2 \|[^\n]*\| 7 \| 35 \|\n/,
		);
		expect(markdown).toMatch(/\| afora \| c-2 \|[^\n]*\| 6 \| 40 \| 1 \|\n/);
		expect(markdown).toMatch(/\| afora \| c-1 \|[^\n]*\| 30 \| 29 \| — \|\n/);
		expect(markdown).toContain("| Median model calls | Median tool calls |");
	});

	test("usage.json counts the calls of each execute_code apart, and only in a code mode run", () => {
		const entries = [
			{ role: "user" as const, content: "brief" },
			{
				role: "assistant" as const,
				content: [
					{
						type: "tool_use",
						id: "x1",
						name: "execute_code",
						input: { code: "a" },
					},
				],
				usage: usage(100, 1_000),
				model: SONNET,
			},
			{
				role: "user" as const,
				content: [{ type: "tool_result", tool_use_id: "x1", content: "1" }],
			},
			{
				role: "assistant" as const,
				content: [{ type: "text", text: "done" }],
				usage: usage(10, 1_200),
				model: SONNET,
			},
		];
		const code = usageReport(entries, {
			model: SONNET,
			innerCalls: new Map([["x1", 7]]),
		});
		expect(code.calls[0]).toMatchObject({
			tool: "execute_code",
			innerCalls: 7,
		});
		expect(code.innerCalls).toBe(7);
		const direct = usageReport(entries, { model: SONNET });
		expect(direct.calls[0]).not.toHaveProperty("innerCalls");
		expect(direct).not.toHaveProperty("innerCalls");
		expect(existsSync(ROOT)).toBe(true);
	});
});
