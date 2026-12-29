/** The part of the tool loop that runs what the model asked for. */
import { InvalidModelDeclaration, ModelAborted } from "./exceptions";
import type { ModelMessage, ModelTool, ModelToolCall } from "./types";

/** The names the providers take. */
export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The most characters of one result sent to the model. */
const RESULT_LIMIT = 20_000;
const CUT = "\n[cut]";

/** The tools of a call by name; refused before any request when one is not usable. */
export function offeredOf(
	tools: readonly ModelTool[] | undefined,
): ReadonlyMap<string, ModelTool> {
	const refused = (reason: string) =>
		new InvalidModelDeclaration({ source: "modelOf", details: { reason } });
	const offered = new Map<string, ModelTool>();
	if (tools === undefined) return offered;
	if (!Array.isArray(tools)) throw refused("Expected `tools` to be a list.");
	for (const tool of tools as readonly ModelTool[]) {
		const name = tool?.name;
		if (typeof name !== "string" || !TOOL_NAME.test(name)) {
			throw refused(
				`Expected the tool "${String(name).slice(0, 80)}" to have a name of 1 to 64 letters, digits, _ and -.`,
			);
		}
		if (offered.has(name)) throw refused(`Two tools are named "${name}".`);
		if (
			typeof tool.run !== "function" ||
			typeof tool.description !== "string" ||
			typeof tool.inputSchema !== "object" ||
			tool.inputSchema === null
		) {
			throw refused(
				`Expected the tool "${name}" to have a description, an inputSchema and a run function.`,
			);
		}
		offered.set(name, tool);
	}
	return offered;
}

/**
 * The inputs an adapter could not read, such as arguments that are not JSON:
 * it gives the call an empty object and adds it here, and the call is an
 * error result, its tool not run.
 */
export const unreadable = new WeakSet<object>();

/** The result of a call that ran no tool to the end: nothing of why but the status. */
const failed = (status: 400 | 404 | 500, title: string, detail: string) => ({
	content: JSON.stringify({
		type: `urn:afora:exception:${title}`,
		title,
		status,
		detail,
	}),
	isError: true as const,
});

function cut(content: string): string {
	if (content.length <= RESULT_LIMIT) return content;
	let end = RESULT_LIMIT - CUT.length;
	// Not between the two halves of a character.
	const last = content.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end--;
	return content.slice(0, end) + CUT;
}

/**
 * The tool message of each of `calls`, run one by one in order, `onStart`
 * being told the name of each tool before it runs. A tool not
 * offered, or one that throws or gives no text, is an error result. Once
 * `signal` aborts, no other tool starts and `ModelAborted` is thrown.
 */
export async function resultsOf(
	calls: readonly ModelToolCall[],
	offered: ReadonlyMap<string, ModelTool>,
	signal: AbortSignal | undefined,
	onStart?: (name: string) => void,
): Promise<ModelMessage[]> {
	const ensureGoing = () => {
		if (signal?.aborted) throw new ModelAborted({ source: "modelOf" });
	};
	const messages: ModelMessage[] = [];
	for (const { id, name, input } of calls) {
		ensureGoing();
		const tool = offered.get(name);
		let result: { readonly content: string; readonly isError?: true };
		if (!tool) {
			result = failed(404, "NotFound", "Unknown tool.");
		} else if (unreadable.has(input as object)) {
			result = failed(
				400,
				"InvalidInput",
				"The arguments are not a JSON object.",
			);
		} else {
			onStart?.(tool.name);
			try {
				result = await tool.run(input, signal ? { signal } : {});
				if (typeof result?.content !== "string") throw new TypeError();
			} catch {
				result = failed(500, "UnexpectedError", "Internal error.");
			}
		}
		messages.push({
			role: "tool",
			toolCallId: id,
			content: cut(result.content),
			...(result.isError ? { isError: true as const } : {}),
		});
	}
	ensureGoing();
	return messages;
}
