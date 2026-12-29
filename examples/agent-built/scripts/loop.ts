/**
 * The tool-use loop both sides of the evaluation run: the same model, effort,
 * turns and stop rules, only the tools differ (the afora MCP server, or the
 * files, type check and smoke requests of a baseline). It writes
 * transcript.jsonl, tool-calls.json and usage.json (scripts/usage.ts) into
 * the run directory.
 */
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import Ajv from "ajv";
import { unreadable } from "../../../packages/ai/src/loop.ts";
import { reachedCheapPath } from "../eval/cold.ts";
import { costOfResponse, type Meter } from "./budget.ts";
import { baseParams, type ModelOptions } from "./claude.ts";
import type { RecordedCall, ToolResult } from "./mcp.ts";
import {
	type ApiUsage,
	type TranscriptEntry,
	usageReport,
	writeUsageJson,
} from "./usage.ts";

export interface LoopInput {
	readonly client: Anthropic;
	readonly options: ModelOptions;
	readonly system: string;
	readonly tools: Anthropic.Beta.BetaTool[];
	readonly brief: string;
	readonly maxTurns: number;
	/** What every response is charged to; once spent, the run stops (scripts/budget.ts). */
	readonly budget: Meter;
	/** What a response that was cut, or a request with no event, is charged (lostCostOf). */
	readonly lostCostUsd: number;
	readonly dir: string;
	/** A cold run: the tool the cheap path starts with (eval/cold.ts). */
	readonly entryTool?: string;
	readonly call: (
		name: string,
		args: Record<string, unknown>,
	) => Promise<LoopToolResult>;
}

/**
 * What a tool answered. `recorded` replaces the call in tool-calls.json:
 * the calls an `execute_code` made, in place of the code (scripts/code-mode.ts).
 */
export interface LoopToolResult extends ToolResult {
	readonly recorded?: readonly RecordedCall[];
}

export interface LoopResult {
	readonly turns: number;
	/** The calls in tool-calls.json: for a code mode run, the calls its code made. */
	readonly calls: number;
	/** end_turn, max-turns, max_tokens, refusal, budget... */
	readonly stop: string;
	/** With an `entryTool`: whether the run called it before any `afora_docs` call, from every tool_use block in order. */
	readonly cheapPath?: boolean;
	/** The tool inputs that did not parse. */
	readonly unparsedInputs: number;
}

/**
 * Whether `error` is the SDK's failure to parse the JSON of a tool input, which
 * ends the stream: the response is cut at the block that did not parse.
 */
export const isToolInputParseError = (error: unknown): error is Error =>
	error instanceof Error &&
	error.message.startsWith("Unable to parse tool parameter JSON");

/** How much of the JSON that did not parse the model is shown back. */
const EXCERPT = 300;

/**
 * What the model is told when an input does not parse: the SDK's message and
 * a bounded excerpt of the JSON it received. The block it sent is not in the
 * conversation any more (it is sent back with an empty input), so the model
 * does not have its own text; the excerpt is the start of it.
 */
function parseMessage(error: Error): string {
	const [message, ...rest] = error.message.split(". JSON: ");
	const json = rest.join(". JSON: ");
	return json
		? `${message}. The JSON received began: ${json.slice(0, EXCERPT)}${json.length > EXCERPT ? "…" : ""}`
		: error.message;
}

/**
 * A check of the input of each tool against its input schema, by tool name,
 * before the tool is called. A schema that does not compile is not checked
 * here: the tool answers for its own input.
 */
export function inputCheckers(
	tools: readonly Anthropic.Beta.BetaTool[],
): Map<string, (input: unknown) => string | undefined> {
	const ajv = new Ajv({ strict: false, allErrors: true });
	const checkers = new Map<string, (input: unknown) => string | undefined>();
	for (const tool of tools) {
		try {
			const { $schema: _, ...schema } = tool.input_schema as Record<
				string,
				unknown
			>;
			const validate = ajv.compile(schema);
			// undeclared keys are not an error here, on either side: the MCP server
			// ignores them, and a baseline tool takes the keys it reads
			checkers.set(tool.name, (input) => {
				if (validate(input)) return undefined;
				const errors = (validate.errors ?? []).filter(
					(error) => error.keyword !== "additionalProperties",
				);
				return errors.length > 0 ? ajv.errorsText(errors) : undefined;
			});
		} catch {}
	}
	return checkers;
}

/**
 * The response the SDK had when a tool input did not parse: the blocks up to
 * and including the one that did not (the last), its input empty in the
 * block, and the id of that block. The API requires a tool_use block for each
 * tool_result, so the loop answers the blocks it has.
 */
function cutAtParseError(
	snapshot: Anthropic.Beta.BetaMessage | undefined,
): { content: Anthropic.Beta.BetaContentBlock[]; badId: string } | undefined {
	const blocks = snapshot?.content;
	const last = blocks?.at(-1);
	if (!blocks || last?.type !== "tool_use") return undefined;
	const content = blocks.map((block) =>
		block.type === "tool_use"
			? {
					type: "tool_use" as const,
					id: block.id,
					name: block.name,
					input: block === last ? {} : block.input,
				}
			: block,
	) as Anthropic.Beta.BetaContentBlock[];
	return { content, badId: last.id };
}

export async function toolLoop(input: LoopInput): Promise<LoopResult> {
	const { client, options, system, tools, brief, maxTurns, dir, call } = input;
	const { budget, lostCostUsd } = input;
	const charge = (response: { model?: string; usage?: ApiUsage }) => {
		if (!response.usage) return;
		budget.charge(
			costOfResponse(response.model ?? options.model, response.usage),
		);
	};
	// what the stream of a cut response reported has its input and next to no
	// output, and a request with no event reported nothing
	const chargeLost = (seen?: { model?: string; usage?: ApiUsage }) => {
		// the provider priced it itself (scripts/openrouter.ts)
		if (seen?.usage?.cost !== undefined) return charge(seen);
		const reported = seen?.usage
			? costOfResponse(seen.model ?? options.model, seen.usage)
			: 0;
		budget.charge(Math.max(lostCostUsd, reported));
	};
	const checkers = inputCheckers(tools);
	// every tool_use of the run in order, rejected ones included (the cheap path)
	const asked: string[] = [];
	let unparsedInputs = 0;
	const calls: RecordedCall[] = [];
	const entries: TranscriptEntry[] = [];
	// the calls each execute_code made, by tool_use id (usage.json)
	const innerCalls = new Map<string, number>();
	const transcript = join(dir, "transcript.jsonl");
	const log = (entry: TranscriptEntry) => {
		entries.push(entry);
		return appendFile(transcript, `${JSON.stringify(entry)}\n`);
	};
	const messages: Anthropic.Beta.BetaMessageParam[] = [
		{ role: "user", content: brief },
	];
	await log({ role: "user", content: brief });
	let stop = "max-turns";
	let turn = 0;
	let failed = false;
	try {
		for (; turn < maxTurns; turn++) {
			if (budget.exhausted) {
				stop = "budget";
				break;
			}
			const stream = client.beta.messages.stream({
				...baseParams(options),
				system,
				tools,
				messages,
			});
			// what the stream reported before a failure: the request is billed all
			// the same (the snapshot is the SDK's own, changed as the response streams)
			let seen: Anthropic.Beta.BetaMessage | undefined;
			if (typeof stream.on === "function") {
				stream.on("streamEvent", (_event, snapshot) => {
					seen = snapshot;
				});
			}
			let message: Anthropic.Beta.BetaMessage;
			// the tool_use whose input did not parse, and what the model is told
			const unparsed = new Map<string, string>();
			try {
				message = await stream.finalMessage();
			} catch (error) {
				const cut = isToolInputParseError(error)
					? cutAtParseError(seen)
					: undefined;
				if (!seen || !cut || !isToolInputParseError(error)) {
					chargeLost(seen);
					if (seen) {
						await log({
							role: "assistant",
							error: error instanceof Error ? error.message : String(error),
							model: seen.model,
							usage: seen.usage,
						});
					}
					throw error;
				}
				// The stream ended at the block that did not parse: the response has
				// no stop reason and nothing after that block, and its usage is what
				// the stream had reported. Its tool_use blocks are answered below.
				unparsed.set(cut.badId, parseMessage(error));
				unparsedInputs++;
				await log({
					role: "assistant",
					content: cut.content,
					error: error.message,
					model: seen.model,
					usage: seen.usage,
				});
				message = { ...seen, content: cut.content, stop_reason: "tool_use" };
			}
			// a parse error cut the stream: its output was not reported
			if (unparsed.size > 0) chargeLost(message);
			else charge(message);
			if (unparsed.size === 0) {
				await log({
					role: "assistant",
					content: message.content,
					stop_reason: message.stop_reason,
					usage: message.usage,
					model: message.model,
				});
			}
			if (message.stop_reason === "refusal") {
				stop = "refusal";
				break;
			}
			if (message.stop_reason === "max_tokens") {
				// a tool input cut off here can still parse; never run it
				stop = "max_tokens";
				break;
			}
			messages.push({ role: "assistant", content: message.content });
			if (message.stop_reason === "pause_turn") continue;
			const uses = message.content.filter(
				(block): block is Anthropic.Beta.BetaToolUseBlock =>
					block.type === "tool_use",
			);
			if (uses.length === 0) {
				stop = message.stop_reason ?? "end_turn";
				break;
			}
			const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
			for (const use of uses) {
				asked.push(use.name);
				const args = (use.input ?? {}) as Record<string, unknown>;
				// an input that does not parse, or does not match the schema of its
				// tool, never reaches the tool: the model is told, and goes on
				const detail = unparsed.has(use.id)
					? undefined
					: checkers.get(use.name)?.(use.input ?? {});
				// another provider marks arguments that are not a JSON object
				const unread = unreadable.has(use.input as object);
				if (unread) unparsedInputs++;
				const problem =
					unparsed.get(use.id) ??
					(unread
						? `The arguments of ${use.name} are not a JSON object.`
						: detail
							? `The input does not match the input schema of ${use.name}: ${detail}`
							: undefined);
				if (problem !== undefined) {
					results.push({
						type: "tool_result",
						tool_use_id: use.id,
						content: problem,
						is_error: true,
					});
					continue;
				}
				const result = await call(use.name, args);
				if (result.recorded) {
					calls.push(...result.recorded);
					innerCalls.set(use.id, result.recorded.length);
				} else {
					calls.push({
						tool: use.name,
						arguments: args,
						isError: result.isError,
					});
				}
				results.push({
					type: "tool_result",
					tool_use_id: use.id,
					content: result.text,
					...(result.isError ? { is_error: true } : {}),
				});
			}
			messages.push({ role: "user", content: results });
			await log({ role: "user", content: results });
		}
		return {
			// a run that stops on the budget did not make the request of this turn
			turns: stop === "budget" ? turn : turn + 1,
			calls: calls.length,
			stop,
			unparsedInputs,
			...(input.entryTool
				? { cheapPath: reachedCheapPath(asked, input.entryTool) }
				: {}),
		};
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		await writeFile(
			join(dir, "tool-calls.json"),
			`${JSON.stringify(calls, null, "\t")}\n`,
		);
		await writeUsageJson(
			dir,
			usageReport(entries, {
				model: options.model,
				failed,
				...(innerCalls.size > 0 ? { innerCalls } : {}),
			}),
		);
	}
}
