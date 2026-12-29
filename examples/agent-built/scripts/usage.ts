/**
 * What a run used of the Claude API, and what it cost: the usage of every
 * request summed, priced with scripts/prices.ts, and the share of each tool
 * call. Read from the entries of a run's transcript.jsonl, as scripts/loop.ts
 * writes them (and as the transcripts of the published runs hold them), so a
 * new run and a backfilled one are measured the same way.
 *
 * The cost of a tool call, written to usage.json:
 *   - its output tokens: the output tokens of the response that asked for it,
 *     shared among the calls of that response by the length of their input;
 *   - its result tokens: what its result added to the next request, the
 *     growth of the prompt (input + cache write + cache read) from one request
 *     to the next, less the output tokens of the response in between, shared
 *     among the results by their length. When that difference does not isolate
 *     the results (it is negative), or the next request is not recorded (a run
 *     that failed), they are estimated from their length, with the characters
 *     per token the run's own isolated results give (2.6 when it has none);
 *   - priced as the output tokens at the output price, and the result tokens
 *     at the 5-minute cache-write price once, then the cache-read price for
 *     every later request of the run, which reads them again.
 * An `execute_code` call (a code mode run) is priced as any other: the code
 * it sends is its output, what the code returns its result; the tool calls
 * the code made cost no tokens of their own and are counted apart
 * (`innerCalls`, from the loop).
 * The tokens of the system prompt, the tool definitions and the brief, and the
 * responses that call no tool, belong to no call: the calls add up to less
 * than the run.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PRICES_AS_OF, type Price, priceOf } from "./prices.ts";

/** The usage of one request or more, in tokens. */
export interface Usage {
	readonly requests: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheWrite5mTokens: number;
	readonly cacheWrite1hTokens: number;
	readonly cacheReadTokens: number;
}

export const NO_USAGE: Usage = {
	requests: 0,
	inputTokens: 0,
	outputTokens: 0,
	cacheWrite5mTokens: 0,
	cacheWrite1hTokens: 0,
	cacheReadTokens: 0,
};

/** The `usage` of an API response, as the transcript keeps it. */
export interface ApiUsage {
	readonly input_tokens?: number | null;
	readonly output_tokens?: number | null;
	readonly cache_creation_input_tokens?: number | null;
	readonly cache_read_input_tokens?: number | null;
	readonly cache_creation?: {
		readonly ephemeral_5m_input_tokens?: number | null;
		readonly ephemeral_1h_input_tokens?: number | null;
	} | null;
	/** What the provider says the request cost, in US dollars: preferred to the price table. */
	readonly cost?: number;
}

/**
 * The usage of one response. A cache write without its split by lifetime is
 * counted as 5-minute writes, the lifetime the scripts ask for.
 */
export function usageOfResponse(usage: ApiUsage): Usage {
	const written = usage.cache_creation_input_tokens ?? 0;
	const split = usage.cache_creation;
	const oneHour = split ? (split.ephemeral_1h_input_tokens ?? 0) : 0;
	const fiveMinutes = split ? (split.ephemeral_5m_input_tokens ?? 0) : written;
	return {
		requests: 1,
		inputTokens: usage.input_tokens ?? 0,
		outputTokens: usage.output_tokens ?? 0,
		cacheWrite5mTokens: fiveMinutes,
		cacheWrite1hTokens: oneHour,
		cacheReadTokens: usage.cache_read_input_tokens ?? 0,
	};
}

export const addUsage = (a: Usage, b: Usage): Usage => ({
	requests: a.requests + b.requests,
	inputTokens: a.inputTokens + b.inputTokens,
	outputTokens: a.outputTokens + b.outputTokens,
	cacheWrite5mTokens: a.cacheWrite5mTokens + b.cacheWrite5mTokens,
	cacheWrite1hTokens: a.cacheWrite1hTokens + b.cacheWrite1hTokens,
	cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
});

/** The tokens of the prompt of a request: input, cache write and cache read. */
const promptTokens = (usage: Usage): number =>
	usage.inputTokens +
	usage.cacheWrite5mTokens +
	usage.cacheWrite1hTokens +
	usage.cacheReadTokens;

/** What a usage costs at a price, in US dollars. */
export function costOf(usage: Usage, price: Price): number {
	return (
		(usage.inputTokens * price.input +
			usage.outputTokens * price.output +
			usage.cacheWrite5mTokens * price.cacheWrite5m +
			usage.cacheWrite1hTokens * price.cacheWrite1h +
			usage.cacheReadTokens * price.cacheRead) /
		1_000_000
	);
}

/** Dollars to the millionth of a dollar, so the files stay readable. */
export const roundUsd = (usd: number): number =>
	Math.round(usd * 1_000_000) / 1_000_000;

/** One line of transcript.jsonl. */
export interface TranscriptEntry {
	readonly role: "user" | "assistant";
	readonly content?: unknown;
	readonly usage?: ApiUsage;
	readonly stop_reason?: string | null;
	/** The model that answered, when the transcript records it (the API may fall back to another). */
	readonly model?: string;
	/** A request whose response failed: the usage is what the stream reported before it did. */
	readonly error?: string;
}

/** What one tool call cost. */
export interface ToolCallUsage {
	readonly tool: string;
	/** The request whose response asked for the call, from 1. */
	readonly request: number;
	readonly outputTokens: number;
	readonly resultTokens: number;
	/** How the result tokens were found: the growth of the next request, an estimate from the length, or never sent. */
	readonly resultFrom: "delta" | "estimate" | "not sent";
	readonly costUsd?: number;
	/** For an `execute_code` call: the tool calls its code made, counted apart (their cost is in the result). */
	readonly innerCalls?: number;
}

/** usage.json: the usage and cost of a run, and of each of its tool calls. */
export interface UsageReport {
	readonly pricesAsOf: string;
	readonly model: string;
	readonly usage: Usage;
	/** Absent when a model of the run is not in the price table. */
	readonly costUsd?: number;
	/** The models of the run's requests the price table does not have: why `costUsd` is absent. */
	readonly unpricedModels?: readonly string[];
	readonly calls: readonly ToolCallUsage[];
	/** In a code mode run: the tool calls the code of every `execute_code` made. */
	readonly innerCalls?: number;
}

/** Characters per token when a run has no isolated result to measure it: what the runs of 2026-12-15 give. */
export const DEFAULT_CHARS_PER_TOKEN = 2.6;

interface ToolUse {
	readonly id: string;
	readonly name: string;
	readonly input: unknown;
}

const blocks = (content: unknown): Record<string, unknown>[] =>
	Array.isArray(content)
		? content.filter(
				(block): block is Record<string, unknown> =>
					typeof block === "object" && block !== null,
			)
		: [];

const toolUsesOf = (content: unknown): ToolUse[] =>
	blocks(content)
		.filter((block) => block.type === "tool_use")
		.map((block) => ({
			id: String(block.id),
			name: String(block.name),
			input: block.input,
		}));

/** The length of each tool result of a user message, by tool_use_id. */
function resultLengths(content: unknown): Map<string, number> {
	const lengths = new Map<string, number>();
	for (const block of blocks(content)) {
		if (block.type !== "tool_result") continue;
		const text =
			typeof block.content === "string"
				? block.content
				: JSON.stringify(block.content ?? "");
		lengths.set(String(block.tool_use_id), text.length);
	}
	return lengths;
}

/** `total` shared by `weights`, each weight at least 1. */
function share(total: number, weights: readonly number[]): number[] {
	const safe = weights.map((w) => Math.max(1, w));
	const sum = safe.reduce((a, b) => a + b, 0);
	return safe.map((w) => (total * w) / sum);
}

interface Request {
	readonly usage: Usage;
	readonly model: string;
	/** What the provider says it cost, when it does. */
	readonly cost?: number;
	readonly uses: readonly ToolUse[];
	/** The lengths of the results that answered it, when the transcript has them. */
	readonly results: Map<string, number>;
}

/**
 * The usage report of a run from its transcript. `model` is the model of the
 * run, used for a request whose entry names none; `failed` says the run
 * stopped on an error, so results after the last recorded request were sent
 * (in a request whose response is lost) rather than never sent.
 */
export function usageReport(
	entries: readonly TranscriptEntry[],
	{
		model,
		failed = false,
		innerCalls,
	}: {
		model: string;
		failed?: boolean;
		/** The tool calls the code of each `execute_code` made, by tool_use id. */
		innerCalls?: ReadonlyMap<string, number>;
	},
): UsageReport {
	const requests: Request[] = [];
	entries.forEach((entry, index) => {
		if (entry.role !== "assistant" || !entry.usage) return;
		const next = entries[index + 1];
		requests.push({
			usage: usageOfResponse(entry.usage),
			model: entry.model ?? model,
			...(entry.usage.cost === undefined ? {} : { cost: entry.usage.cost }),
			uses: toolUsesOf(entry.content),
			results: next?.role === "user" ? resultLengths(next.content) : new Map(),
		});
	});
	const usage = requests.reduce((sum, r) => addUsage(sum, r.usage), NO_USAGE);
	let cost: number | undefined = 0;
	const unpriced = new Set<string>();
	for (const request of requests) {
		const price = priceOf(request.model);
		const own =
			request.cost ?? (price ? costOf(request.usage, price) : undefined);
		if (own === undefined) unpriced.add(request.model);
		cost = own !== undefined && cost !== undefined ? cost + own : undefined;
	}

	// what each response's results added to the next request, when the growth isolates it
	const added = requests.map((request, index) => {
		const next = requests[index + 1];
		if (!next) return undefined;
		const delta =
			promptTokens(next.usage) -
			promptTokens(request.usage) -
			request.usage.outputTokens;
		return delta >= 0 ? delta : undefined;
	});
	let chars = 0;
	let tokens = 0;
	requests.forEach((request, index) => {
		const delta = added[index];
		if (delta === undefined || delta === 0 || request.uses.length === 0) return;
		chars += [...request.results.values()].reduce((a, b) => a + b, 0);
		tokens += delta;
	});
	const charsPerToken =
		tokens > 0 && chars > 0 ? chars / tokens : DEFAULT_CHARS_PER_TOKEN;

	const calls: ToolCallUsage[] = [];
	requests.forEach((request, index) => {
		if (request.uses.length === 0) return;
		const price = priceOf(request.model);
		const lengths = request.uses.map((use) => request.results.get(use.id) ?? 0);
		const outputs = share(
			request.usage.outputTokens,
			request.uses.map((use) => JSON.stringify(use.input ?? {}).length),
		);
		const hasNext = index + 1 < requests.length;
		const sent = hasNext || failed;
		const delta = added[index];
		const resultFrom: ToolCallUsage["resultFrom"] = !sent
			? "not sent"
			: delta !== undefined
				? "delta"
				: "estimate";
		const resultTotal =
			resultFrom === "delta"
				? (delta as number)
				: resultFrom === "estimate"
					? lengths.reduce((a, b) => a + b, 0) / charsPerToken
					: 0;
		const results = share(resultTotal, lengths);
		// the requests after the one the results were added to read them from the cache
		const laterReads = Math.max(0, requests.length - (index + 2));
		request.uses.forEach((use, i) => {
			const output = outputs[i] ?? 0;
			const result = results[i] ?? 0;
			calls.push({
				tool: use.name,
				request: index + 1,
				outputTokens: Math.round(output),
				resultTokens: Math.round(result),
				resultFrom,
				...(innerCalls?.has(use.id)
					? { innerCalls: innerCalls.get(use.id) as number }
					: {}),
				...(price
					? {
							costUsd: roundUsd(
								(output * price.output +
									result *
										(price.cacheWrite5m + price.cacheRead * laterReads)) /
									1_000_000,
							),
						}
					: {}),
			});
		});
	});
	return {
		pricesAsOf: PRICES_AS_OF,
		model,
		usage,
		...(cost !== undefined ? { costUsd: roundUsd(cost) } : {}),
		...(unpriced.size > 0 ? { unpricedModels: [...unpriced].sort() } : {}),
		calls,
		...(innerCalls
			? {
					innerCalls: [...innerCalls.values()].reduce((a, b) => a + b, 0),
				}
			: {}),
	};
}

/** The entries of a transcript.jsonl. */
export function parseTranscript(text: string): TranscriptEntry[] {
	return text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line) as TranscriptEntry);
}

export const USAGE_FILE = "usage.json";

export async function writeUsageJson(
	dir: string,
	report: UsageReport,
	warn: (message: string) => void = console.warn,
): Promise<void> {
	if (report.unpricedModels) {
		warn(
			`${dir}: no price for ${report.unpricedModels.join(", ")} in scripts/prices.ts (as of ${report.pricesAsOf}): the run has no cost`,
		);
	}
	await writeFile(
		join(dir, USAGE_FILE),
		`${JSON.stringify(report, null, "\t")}\n`,
	);
}
