/**
 * Builds the brief with Claude, through the afora MCP server only: a tool-use
 * loop whose tools are the server's tools, run in process. Each run gets a
 * fresh directory under runs/ with what it did and what it made:
 *
 *   transcript.jsonl   every message of the conversation, one per line
 *   tool-calls.json    the tool calls, in order (what scripts/replay.ts replays)
 *   prompts.md         the system prompt and the first message, as sent
 *   run.json           the brief, model, effort, database and context of the run, and when it started and finished
 *   afora.json, src/domain/   the spec and the generated code
 *
 *   bun scripts/build-with-agent.ts --budget <usd> [--run-cost <usd>] [--runs 5] [--brief 2] [--db memory|sqlite] [--context full|lean|code|cold|contract] [--model claude-opus-5-5] [--effort high] [--max-turns 60]
 *
 * --context is what the system prompt carries besides the instructions: `full`
 * (the default, as every run before it) the guide and the whole catalog, `lean`
 * the guide alone, the agent reading the catalog by section through the tools.
 * `code` is `lean` in code mode: the agent gets one tool, execute_code, whose
 * code calls the tools as functions in a sandbox (scripts/code-mode.ts), and
 * tool-calls.json holds the calls the code made. `cold` is what a real session
 * gets: the system prompt is the server's own instructions, the first message
 * the brief and one line saying the project has afora set up, and the agent
 * reaches the guide and the catalog only through the tools (#462). Its run.json
 * records the entry tool (the first of the tool list). `contract` is the
 * server's own instructions and a few lines, for a brief with a route table:
 * the agent compiles it with afora_from_contract (#467).
 *
 * No run is made without a budget (scripts/budget.ts, exit 2); it exits 4 when
 * the budget stops a run or leaves one unmade.
 *
 * scripts/eval.ts runs it for N runs per model, brief and database.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import {
	calledContract,
	type FormulasVariant,
	formulasUsedIn,
	NO_FORMULAS_LINE,
	withoutContract,
	withoutFormulas,
} from "../eval/contract.ts";
import {
	BRIEFS_TEXT,
	type BriefVersion,
	CURRENT_BRIEF,
	isBriefVersion,
} from "../eval/invariants.ts";
import { lostCostOf, type Meter, singleRunBudget } from "./budget.ts";
import {
	clientOrExit,
	type ModelOptions,
	modelOptions,
	runNames,
	writeRunJson,
} from "./claude.ts";
import {
	CODE_TOOL,
	type CodeModeCause,
	causeOf,
	codeModeOf,
	codeModeProblemOf,
	startWorkerd,
} from "./code-mode.ts";
import { type Context, isContext } from "./context.ts";
import { type LoopToolResult, toolLoop } from "./loop.ts";
import { connectMcp, type McpSession, type RecordedCall } from "./mcp.ts";
import { agentInstructions, contractInstructions } from "./prompts.ts";
import { copyStart } from "./start.ts";
import { briefText, type Db, isDb, writeDbModule } from "./storage.ts";

const ROOT = resolve(import.meta.dir, "..");

/**
 * What the system prompt carries besides the instructions: the guide and the
 * catalog, or the guide alone; `code` is the guide alone, in code mode. `cold`
 * and `contract` have neither (scripts/context.ts).
 */
export { CONTEXTS, type Context, isContext } from "./context.ts";

/**
 * The system prompt: the instructions, then the guide and, with `full` (the
 * default), the catalog of the server. With `cold` it is only what the server
 * says of itself, as a client passes it to the model: the instructions the
 * MCP server gives when it is connected, not a copy of them.
 */
export async function systemPrompt(
	mcp: McpSession,
	db: Db = "memory",
	brief: BriefVersion = CURRENT_BRIEF,
	context: Context = "full",
	formulas: FormulasVariant = "on",
): Promise<string> {
	if (context === "cold" || context === "contract") {
		const instructions = mcp.client.getInstructions();
		if (!instructions) {
			throw new Error(
				"The MCP server gave no instructions: a cold or contract run needs them.",
			);
		}
		return context === "cold"
			? instructions
			: `${instructions}\n\n${contractInstructions(db)}`;
	}
	const guide = await mcp.readResource("afora://spec/guide");
	const told = agentInstructions(db, brief, { code: context === "code" });
	const instructions =
		formulas === "off" ? `${told}\n${NO_FORMULAS_LINE}` : told;
	const prompt = `${instructions}\n\n<resource uri="afora://spec/guide">\n${guide}\n</resource>`;
	if (context !== "full") return prompt;
	const catalog = await mcp.readResource("afora://catalog");
	return `${prompt}\n\n<resource uri="afora://catalog">\n${catalog}\n</resource>`;
}

/** The one line a cold run is told besides the brief. */
export const COLD_LINE = "This project already has afora set up.";

/**
 * The first message of a run: the brief, or with `cold` the line that says the
 * project has afora set up and the brief, and nothing else. Everything else a
 * cold run learns is what the server's instructions and tools say.
 */
export const userPrompt = (brief: string, context: Context = "full"): string =>
	context === "cold" ? `${COLD_LINE}\n\n${brief}` : brief;

export async function toolsOf(
	mcp: McpSession,
): Promise<Anthropic.Beta.BetaTool[]> {
	const { tools } = await mcp.client.listTools();
	return tools.map((tool) => ({
		name: tool.name,
		description: tool.description ?? "",
		input_schema: tool.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
		// inputs stream as generated; the MCP server validates each one against
		// its schema and answers an invalid one with an error result
		eager_input_streaming: true,
	}));
}

/** One afora run: the brief, database and model it is built with. */
export interface AgentRun {
	readonly options: ModelOptions;
	readonly brief: BriefVersion;
	readonly db: Db;
	readonly maxTurns: number;
	/** What the requests of the run are charged to (scripts/budget.ts). */
	readonly budget: Meter;
	/** `--run-cost`: what a run of a model of unknown price is held to cost. */
	readonly runCost?: number;
	/** `full` by default. */
	readonly context?: Context;
	/** `on` by default; recorded from brief 6. */
	readonly formulas?: FormulasVariant;
}

/** What a code mode run did with execute_code, for its run.json. */
export interface CodeModeStats {
	/** The execute_code calls. */
	readonly executions: number;
	/** The tool calls their code made that reached a tool. */
	readonly innerCalls: number;
	/** The `urn:afora:code-mode:*` problems the executions answered, by type. */
	readonly problems: Readonly<Record<string, number>>;
}

/** The tools of a run and how a call reaches them, for its context. */
interface Toolset {
	readonly tools: Anthropic.Beta.BetaTool[];
	readonly call: (
		name: string,
		args: Record<string, unknown>,
	) => Promise<LoopToolResult>;
	/** The text prompts.md adds after the prompts: the description of execute_code. */
	readonly note: string;
	/** For a code mode run: what it did, and why it wrote no valid spec. */
	readonly finish: () => Promise<{
		codeMode?: CodeModeStats;
		error?: string;
	}>;
	readonly close: () => Promise<void>;
}

/** The tools of the server, called directly. */
async function directTools(mcp: McpSession): Promise<Toolset> {
	return {
		tools: await toolsOf(mcp),
		call: (name, args) => mcp.callTool(name, args),
		note: "",
		finish: async () => ({}),
		close: async () => {},
	};
}

/** Whether the project holds a spec afora_spec_validate finds valid. */
async function hasValidSpec(mcp: McpSession): Promise<boolean> {
	const result = await mcp.callTool("afora_spec_validate", {});
	if (result.isError) return false;
	try {
		return (JSON.parse(result.text) as { valid?: unknown }).valid === true;
	} catch {
		return false;
	}
}

/**
 * execute_code over the tools of the server, its code run in workerd (as
 * the sandbox user when one is set). Each execution's inner calls replace
 * it in tool-calls.json; a run that ends with no valid spec says why.
 */
export async function codeTools(
	mcp: McpSession,
	start: typeof startWorkerd = startWorkerd,
): Promise<Toolset> {
	const workerd = await start();
	try {
		let current: RecordedCall[] = [];
		const code = await codeModeOf(mcp, workerd.executor, (call) =>
			current.push(call),
		);
		let executions = 0;
		let innerCalls = 0;
		const problems: Record<string, number> = {};
		let last: { type: string; detail?: string } | undefined;
		return {
			tools: [
				{
					name: code.definition.name,
					description: code.definition.description,
					input_schema: code.definition
						.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
				},
			],
			async call(name, args) {
				if (name !== code.definition.name) {
					return {
						isError: true,
						text: `Unknown tool "${name}".`,
						recorded: [],
					};
				}
				current = [];
				executions += 1;
				const result = await code.run(args);
				const text = result.content.map((block) => block.text).join("\n");
				const recorded = current;
				innerCalls += recorded.length;
				const type = result.isError ? codeModeProblemOf(text) : undefined;
				if (type) {
					problems[type] = (problems[type] ?? 0) + 1;
					let detail: string | undefined;
					try {
						detail = (JSON.parse(text) as { detail?: string }).detail;
					} catch {}
					last = { type, ...(detail ? { detail } : {}) };
				}
				return { isError: result.isError === true, text, recorded };
			},
			note: `\n## Tool ${CODE_TOOL}\n\n${code.definition.description}\n`,
			async finish() {
				const codeMode = { executions, innerCalls, problems };
				if (await hasValidSpec(mcp)) return { codeMode };
				const cause: CodeModeCause = causeOf(last);
				return {
					codeMode,
					error: `The code mode run wrote no valid spec (cause: ${cause}${last?.detail ? `: ${last.detail}` : ""}).`,
				};
			},
			close: () => workerd.close(),
		};
	} catch (error) {
		await workerd.close();
		throw error;
	}
}

export async function buildAgentRun(
	client: Anthropic,
	{
		options,
		brief: version,
		db,
		maxTurns,
		budget,
		runCost,
		context = "full",
		formulas = "on",
	}: AgentRun,
	dir: string,
	{ start = startWorkerd }: { start?: typeof startWorkerd } = {},
): Promise<{ turns: number; calls: number; stop: string }> {
	await mkdir(dir, { recursive: true });
	// afora_generate type-checks the project with this tsconfig
	await writeFile(
		join(dir, "tsconfig.json"),
		`${JSON.stringify({ extends: "../../tsconfig.json", include: ["src"] }, null, "\t")}\n`,
	);
	const brief = userPrompt(await briefText(version, db), context);
	await copyStart(version, "afora", dir);
	// the briefs with a variant say which one the run is of
	const variant = version >= 6 ? { formulas } : {};
	const startedAt = new Date().toISOString();
	await writeRunJson(dir, {
		brief: version,
		db,
		...options,
		context,
		...variant,
		startedAt,
	});
	if (db === "sqlite") await writeDbModule(dir);
	const connected = await connectMcp(dir, db);
	// Only `cold` and `contract` are offered afora_from_contract (#467).
	const known =
		context === "cold" || context === "contract"
			? connected
			: withoutContract(connected);
	const mcp = formulas === "off" ? withoutFormulas(known, dir) : known;
	let toolset: Toolset | undefined;
	try {
		const system = await systemPrompt(mcp, db, version, context, formulas);
		toolset =
			context === "code" ? await codeTools(mcp, start) : await directTools(mcp);
		// a cold run is to find the cheap path by the first tool of the list
		const entryTool = context === "cold" ? toolset.tools[0]?.name : undefined;
		if (context === "cold" && !entryTool) {
			throw new Error("The MCP server lists no tool: a cold run needs one.");
		}
		await writeRunJson(dir, {
			brief: version,
			db,
			...options,
			context,
			...variant,
			...(entryTool ? { entryTool } : {}),
			startedAt,
		});
		await writeFile(
			join(dir, "prompts.md"),
			`# Prompts\n\nModel \`${options.model}\`, effort \`${options.effort}\`, context \`${context}\`, run by \`scripts/build-with-agent.ts\`.\n\n## System\n\n${system}\n\n## User\n\n${brief}\n${toolset.note}`,
		);
		const result = await toolLoop({
			client,
			options,
			system,
			tools: toolset.tools,
			brief,
			maxTurns,
			budget,
			lostCostUsd: lostCostOf("afora", options.model, runCost),
			dir,
			call: toolset.call,
			...(entryTool ? { entryTool } : {}),
		});
		const { codeMode, error } = await toolset.finish();
		await writeRunJson(dir, {
			brief: version,
			db,
			...options,
			context,
			...variant,
			...(version >= 6 ? { formulasUsed: await formulasUsedIn(dir) } : {}),
			...(entryTool ? { entryTool } : {}),
			...(result.cheapPath !== undefined
				? { cheapPath: result.cheapPath }
				: {}),
			unparsedInputs: result.unparsedInputs,
			contractTool: await calledContract(dir),
			startedAt,
			finishedAt: new Date().toISOString(),
			stop: result.stop,
			...(result.stop === "budget" ? { budgetStop: true as const } : {}),
			...(codeMode ? { codeMode } : {}),
			...(error ? { error } : {}),
		});
		return result;
	} finally {
		await toolset?.close();
		await mcp.close();
	}
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			runs: { type: "string", default: "5" },
			brief: { type: "string", default: String(CURRENT_BRIEF) },
			db: { type: "string", default: "memory" },
			context: { type: "string", default: "full" },
			model: { type: "string" },
			effort: { type: "string" },
			"max-turns": { type: "string", default: "60" },
			budget: { type: "string" },
			"run-cost": { type: "string" },
		},
	});
	const options = modelOptions(values);
	let budget: ReturnType<typeof singleRunBudget>;
	try {
		// before the key is read, and before anything is written
		budget = singleRunBudget(options.model, values);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
	const client = clientOrExit("build-with-agent");
	const count = Number(values.runs);
	const maxTurns = Number(values["max-turns"]);
	// singleRunBudget refuses a bad one
	const runCost = values["run-cost"]
		? { runCost: Number(values["run-cost"]) }
		: {};
	const brief = Number(values.brief);
	if (!Number.isInteger(count) || count < 1)
		throw new Error("--runs must be a positive integer.");
	if (!isBriefVersion(brief))
		throw new Error(`--brief must be ${BRIEFS_TEXT}.`);
	if (!isDb(values.db)) throw new Error("--db must be memory or sqlite.");
	const db = values.db;
	if (!isContext(values.context))
		throw new Error("--context must be full, lean, code, cold or contract.");
	const context = values.context;

	let short = false;
	for (const name of runNames(count)) {
		if (budget.exhausted) {
			console.error(`runs/${name}: not made, the budget is spent.`);
			short = true;
			continue;
		}
		const dir = join(ROOT, "runs", name);
		console.log(
			`runs/${name}: building brief ${brief} (${db}, ${context} context) with ${options.model} (${options.effort})...`,
		);
		try {
			const { turns, calls, stop } = await buildAgentRun(
				client,
				{ options, brief, db, maxTurns, context, budget, ...runCost },
				dir,
			);
			if (stop === "budget") short = true;
			console.log(
				`runs/${name}: ${calls} tool calls in ${turns} turns, stopped on ${stop}.`,
			);
		} catch (error) {
			if (error instanceof Anthropic.APIError) {
				console.error(
					`runs/${name}: API error ${error.status}: ${error.message}`,
				);
			}
			throw error;
		}
	}
	console.log("Done. Evaluate them with: bun run eval");
	if (short) process.exit(4);
}
