import {
	blueprintOf,
	enumOf,
	optionalOf,
	recordOf,
	recordPluginOf,
} from "@afora/core";

/** The most characters of the text of a message. */
export const MAX_TEXT = 32_000;
/** The most characters of the title of a thread. */
export const MAX_TITLE = 200;

/** What `conversation` adds to a thread. */
export class ConversationRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The subject of who the thread belongs to. No input gives it, and no answer has it. */
		owner: ctx.string({ min: 1 }),
		title: ctx.optional.string({ max: MAX_TITLE }),
		/** What the older messages said, written by a use case of the application. */
		summary: ctx.optional.string({ max: MAX_TEXT }),
		lastMessageAt: ctx.dateTime,
		/** Until when a call that answers holds the thread; a past instant holds nothing. */
		busyUntil: ctx.dateTime,
	})),
	{
		sensitive: ["owner", "summary", "busyUntil"],
		change: ["title", "summary", "lastMessageAt", "busyUntil"],
	},
) {}

/** The owner, the title and the last message of a thread. */
export const Conversation = recordPluginOf("conversation", ConversationRecord, {
	description: "Who the thread belongs to, its title and its last message.",
});

/** The tokens of one answer. */
const Usage = blueprintOf((ctx) => ({
	inputTokens: ctx.integer({ min: 0 }),
	outputTokens: ctx.integer({ min: 0 }),
}));

const Role = enumOf(["user", "assistant"] as const);
const Status = enumOf(["complete", "incomplete"] as const);

/** What `message` adds to a message of a thread. */
export class MessageRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** Its place in the thread, from 1. */
		position: ctx.integer({ min: 1 }),
		/** `<thread>:<position>`, unique, so that no place is taken twice. */
		threadPosition: ctx.string,
		role: Role,
		text: ctx.string({ max: MAX_TEXT }),
		status: Status,
		usage: optionalOf(Usage),
		/** The names of the tools an answer called; never their arguments or results. */
		tools: ctx.list.optional.string,
	})),
	{ unique: ["threadPosition"] },
) {}

/** The place, the role and the text of a message. */
export const Message = recordPluginOf("message", MessageRecord, {
	description: "A message of a thread: its place, who wrote it and its text.",
});
