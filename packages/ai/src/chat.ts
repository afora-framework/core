/**
 * `@afora/ai/chat`: threads and messages as formulas, on entities of the
 * application. `conversation` makes an entity a thread and `message` a
 * message of one, by its key `thread`, and gives the use cases that read and
 * manage the threads of each caller. Experimental.
 */

import {
	blueprintOf,
	Integer,
	listOf,
	propertyOf,
	StringProperty,
} from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import { CALLER } from "./chat/access";
import { FREE } from "./chat/mark";
import { Conversation, Message } from "./chat/records";
import { messageSend } from "./chat/send";
import {
	threadCreate,
	threadDelete,
	threadGet,
	threadList,
	threadMessages,
	threadRename,
} from "./chat/threads";

export { ThreadBusy } from "./chat/exceptions";
export type { HistoryRule } from "./chat/history";
export {
	Conversation,
	ConversationRecord,
	MAX_TEXT,
	MAX_TITLE,
	Message,
	MessageRecord,
} from "./chat/records";
export type { Limit } from "./chat/send";
export { ChatTools, chatToolsOf } from "./chat/tools";
export {
	messageSend,
	threadCreate,
	threadDelete,
	threadGet,
	threadList,
	threadMessages,
	threadRename,
};

/** A standard operation over a thread, for its owner only. */
const OWNED = {
	owner: { key: "owner", context: "userId" },
	access: CALLER,
} as const;

/** Why no operation of a thread is left out: `formulaOf` reads it as data. */
const GUARD = "it is what keeps a thread its owner's";
/** Why no use case of a message is replaced; one may be left out. */
const BUILT = {
	reason: "it reads and writes a thread for its owner only",
	omittable: true,
} as const;

/** A thread: who it belongs to, its title and its last message. */
export const conversation = formulaOf("conversation", {
	version: "1.0.0",
	description:
		"A thread of a chat, which belongs to one caller: the standard use cases give and change it for its owner only.",
	plugins: [Conversation],
	sensitive: {
		owner: "It is what every read and write of a thread is matched by.",
		busyUntil: "The mark of the call that holds the thread; no answer has it.",
		summary:
			"A summary of what was said, which the application writes; no answer of the chat has it.",
	},
	indexes: { byOwner: { where: ["owner"], orderBy: "lastMessageAt" } },
	operations: {
		create: {
			...OWNED,
			omit: ["summary"],
			values: { lastMessageAt: FREE, busyUntil: FREE },
		},
		get: OWNED,
		list: OWNED,
		update: { ...OWNED, omit: ["summary", "lastMessageAt", "busyUntil"] },
		// It would leave the messages behind, and end a thread mid answer.
		delete: {
			...OWNED,
			refused:
				'it would leave the messages of the thread behind: serve "threadDelete", of the formula "message", and leave "delete" out of the actions',
		},
		restore: OWNED,
		// The use cases of other formulas that reach a thread by its id, or
		// many of them: those formulas know nothing of who it belongs to.
		publish: OWNED,
		unpublish: OWNED,
		archive: OWNED,
		unarchive: OWNED,
		tag: OWNED,
		untag: OWNED,
		register: OWNED,
		apiKeyCreate: OWNED,
		apiKeyRevoke: OWNED,
		search: OWNED,
	},
	// Each carries the owner: `without` would serve the operation to anyone.
	keeps: {
		create: GUARD,
		get: GUARD,
		list: GUARD,
		update: GUARD,
		delete: GUARD,
		restore: GUARD,
		publish: GUARD,
		unpublish: GUARD,
		archive: GUARD,
		unarchive: GUARD,
		tag: GUARD,
		untag: GUARD,
		register: GUARD,
		apiKeyCreate: GUARD,
		apiKeyRevoke: GUARD,
		search: GUARD,
	},
} as const);

const route = <const Method extends string, const Path extends string>(
	method: Method,
	path: Path,
) => ({ method, path }) as const;

/** The instructions of the model: sensitive, so that `describe()` has none of them. */
const SystemPrompt = propertyOf({
	name: "SystemPrompt",
	schema: StringProperty.with({ min: 1, max: 32_000 }).type.schema.type.Type(),
	sensitive: true,
});

const History = blueprintOf((ctx) => ({
	last: ctx.optional.integer({ min: 1, max: 200 }),
	maxCharacters: ctx.optional.integer({ min: 1 }),
	summary: ctx.optional.boolean,
}));

/** The messages a caller may send in a window of time. */
const Limit = blueprintOf((ctx) => ({
	max: ctx.integer({ min: 1 }),
	window: blueprintOf((window) => ({
		days: window.optional.integer({ min: 0 }),
		hours: window.optional.integer({ min: 0 }),
		minutes: window.optional.integer({ min: 0 }),
		seconds: window.optional.integer({ min: 0 }),
	})),
}));

/** The keys of a message that only the chat writes. */
const KEPT = [
	"position",
	"threadPosition",
	"role",
	"status",
	"usage",
	"tools",
] as const;

/** A message of a thread, and the use cases of the threads. */
export const message = formulaOf("message", {
	version: "1.0.0",
	description:
		"A message of a thread, by the key thread, with the use cases that read and manage the threads of each caller.",
	requires: { keys: { thread: "entity" } },
	options: {
		model: { type: "value", field: StringProperty },
		system: { type: "value", field: SystemPrompt, optional: true },
		history: { type: "value", field: History, optional: true },
		tools: { type: "value", field: listOf(StringProperty), optional: true },
		maxTokens: {
			type: "value",
			field: Integer.with({ min: 1 }),
			optional: true,
		},
		maxTurns: {
			type: "value",
			field: Integer.with({ min: 1, max: 50 }),
			optional: true,
		},
		limits: { type: "value", field: listOf(Limit), optional: true },
	},
	plugins: [Message],
	keeps: {
		messageSend: BUILT,
		threadCreate: BUILT,
		threadList: BUILT,
		threadGet: BUILT,
		threadRename: BUILT,
		threadDelete: BUILT,
		threadMessages: BUILT,
	},
	indexes: { byThread: { where: ["thread"], orderBy: "position" } },
	operations: {
		create: { omit: [...KEPT] },
		update: { omit: [...KEPT] },
	},
	useCases: {
		messageSend: {
			plugin: messageSend,
			options: {
				model: formulaOption("model"),
				system: formulaOption("system"),
				history: formulaOption("history"),
				tools: formulaOption("tools"),
				maxTokens: formulaOption("maxTokens"),
				maxTurns: formulaOption("maxTurns"),
				messages: formulaOption("limits"),
			},
			route: route("post", "/{threadId}/messages"),
			access: CALLER,
		},
		threadCreate: {
			plugin: threadCreate,
			route: { ...route("post", ""), status: 201 },
			access: CALLER,
		},
		threadList: {
			plugin: threadList,
			route: route("get", ""),
			access: CALLER,
		},
		threadGet: {
			plugin: threadGet,
			route: route("get", "/{threadId}"),
			access: CALLER,
		},
		threadRename: {
			plugin: threadRename,
			route: route("patch", "/{threadId}"),
			access: CALLER,
		},
		threadDelete: {
			plugin: threadDelete,
			route: { ...route("delete", "/{threadId}"), status: 204 },
			access: CALLER,
		},
		threadMessages: {
			plugin: threadMessages,
			route: route("get", "/{threadId}/messages"),
			access: CALLER,
		},
	},
} as const);

/**
 * The formulas of a chat, the export the package.json names: in TypeScript,
 * `formulas: [ChatFormulas.context.conversation]`.
 */
export const ChatFormulas = formulaCatalogOf(conversation, message);

/** The same formulas as data: what the `"afora"` field of the package.json holds. */
export const formulas = formulaEntriesOf(ChatFormulas, {
	module: "@afora/ai/chat",
	export: "ChatFormulas",
});
