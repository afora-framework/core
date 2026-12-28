/**
 * `@afora/ai/chat`: threads and messages as formulas, on entities of the
 * application. `conversation` makes an entity a thread and `message` a
 * message of one, by its key `thread`, and gives the use cases that read and
 * manage the threads of each caller. Experimental.
 */
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "@afora/core/experimental";
import { CALLER } from "./chat/access";
import { Conversation, Message } from "./chat/records";
import {
	threadCreate,
	threadDelete,
	threadGet,
	threadList,
	threadMessages,
	threadRename,
} from "./chat/threads";

export {
	Conversation,
	ConversationRecord,
	MAX_TEXT,
	MAX_TITLE,
	Message,
	MessageRecord,
} from "./chat/records";
export {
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

/** A thread: who it belongs to, its title and its last message. */
export const conversation = formulaOf("conversation", {
	version: "1.0.0",
	description:
		"A thread of a chat, which belongs to one caller: the standard use cases give and change it for its owner only.",
	plugins: [Conversation],
	sensitive: {
		owner: "It is what every read and write of a thread is matched by.",
		summary:
			"A summary of what was said, which the application writes; no answer of the chat has it.",
	},
	indexes: { byOwner: { where: ["owner"], orderBy: "lastMessageAt" } },
	operations: {
		create: OWNED,
		get: OWNED,
		list: OWNED,
		update: OWNED,
		delete: OWNED,
		restore: OWNED,
	},
} as const);

const route = <const Method extends string, const Path extends string>(
	method: Method,
	path: Path,
) => ({ method, path }) as const;

/** A message of a thread, and the use cases of the threads. */
export const message = formulaOf("message", {
	version: "1.0.0",
	description:
		"A message of a thread, by the key thread, with the use cases that read and manage the threads of each caller.",
	requires: { keys: { thread: "entity" } },
	plugins: [Message],
	indexes: { byThread: { where: ["thread"], orderBy: "position" } },
	useCases: {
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
