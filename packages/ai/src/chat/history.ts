/** What of a thread is sent to the model. */
import type { ModelMessage } from "../types";

/** The rule that bounds the history: the option `history` of `message`. */
export interface HistoryRule {
	/** The most messages, the new one counted. 20 by default, 1 to 200. */
	readonly last?: number;
	/** The most characters of them, with the summary. 60,000 by default. */
	readonly maxCharacters?: number;
	/** Puts the `summary` of the thread first. */
	readonly summary?: boolean;
}

export const LAST = 20;
const MAX_CHARACTERS = 60_000;

/** What an incomplete message ends with, so that the model knows. */
const CUT = "[This message was cut off before its end.]";

/** A stored message as far as the history reads it. */
export interface Said {
	readonly role: "user" | "assistant";
	readonly text: string;
	readonly status: "complete" | "incomplete";
}

/**
 * The messages of a call, from `newest` (the last first): the oldest are
 * dropped past the rule, the newest is always sent, and they never start by an
 * assistant message. The `summary` of the thread goes before them.
 */
export function historyOf(
	newest: readonly Said[],
	{ last = LAST, maxCharacters = MAX_CHARACTERS }: HistoryRule,
	summary: string | undefined,
): ModelMessage[] {
	const kept: ModelMessage[] = [];
	let size = summary?.length ?? 0;
	for (const { role, text, status } of newest.slice(0, last)) {
		const content =
			status === "incomplete" ? [text, CUT].filter(Boolean).join("\n\n") : text;
		// An answer with no text is nothing to send.
		if (content === "") continue;
		size += content.length;
		if (kept.length > 0 && size > maxCharacters) break;
		kept.push({ role, content });
	}
	kept.reverse();
	while (kept[0]?.role === "assistant") kept.shift();
	return summary === undefined
		? kept
		: [
				{
					role: "user",
					content: `Summary of the conversation so far:\n${summary}`,
				},
				...kept,
			];
}
