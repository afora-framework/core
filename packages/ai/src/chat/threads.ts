/** The use cases that read and manage a thread. */
import {
	blueprintOf,
	listOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { OWN, ownThread, written } from "./access";
import { MAX_TITLE } from "./records";
import { type Target, tenantOf, threadsOf } from "./target";
import {
	messageFields,
	messageView,
	type Row,
	threadFields,
	threadView,
} from "./views";

/** The most threads `threadList` gives, the last ones written to first. */
const MAX_THREADS = 100;
/** The most messages `threadMessages` gives, the last ones of the thread. */
const MAX_MESSAGES = 200;
/** The most messages one write of `threadDelete` removes. */
const DELETED = 500;
/** An instant before any call: a thread that nothing holds. */
const FREE = "1970-01-01T00:00:00.000Z";

type Options = Readonly<Record<string, unknown>>;

interface Messages {
	findMany(query: object): Promise<readonly Row[]>;
	deleteMany(write: object): Promise<unknown>;
}

interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The inputs of the use cases. */
const Inputs = blueprintOf((ctx) => ({
	title: ctx.string({ min: 1, max: MAX_TITLE }),
	userId: ctx.string({ min: 1 }),
}));
const { title, userId } = Inputs.properties;

const none = blueprintOf(() => ({}));

/** What every use case of a thread is made of. */
function chatOf(
	target: Target,
	{ name, ...settings }: Options,
	verb: string,
	actions: readonly string[],
) {
	const threads = threadsOf(target, actions);
	const id = threads.thread.field("id").field;
	return {
		...threads,
		byId: blueprintOf(() => ({ threadId: id })),
		base: {
			...settings,
			name: (name as string | undefined) ?? `${verb}${target.entityName}`,
			context: blueprintOf(() => ({ userId })),
		},
	};
}

const itemOf = (thread: Target) => {
	const item = threadFields(thread);
	return blueprintOf(() => ({ item }));
};

const one = (thread: Row) => ({ item: threadView(thread) });

/** Makes a thread of the caller. */
export const threadCreate = useCasePluginOf("threadCreate", {
	description: "Makes a thread of the caller.",
	requires: { plugins: ["message"] },
	compile: (target, options) => {
		const { base, repository, thread } = chatOf(
			target,
			options,
			"ThreadCreate",
			["create"],
		);
		return {
			...base,
			blueprint: blueprintOf((ctx) => ({
				title: ctx.optional.string({ min: 1, max: MAX_TITLE }),
			})),
			response: itemOf(thread),
			dependencies: { threads: repository },
			steps: [
				{
					build: thread.entity,
					values: {
						...tenantOf(thread),
						owner: "$context.userId",
						title: "$input.title",
						lastMessageAt: "$now",
						busyUntil: FREE,
					},
					as: "made",
				},
				{ create: "threads", value: "$made", as: "saved" },
				{ run: "view", fn: one, args: ["$saved"], as: "view" },
				{ return: "$view" },
			],
		};
	},
});

/** The threads of the caller. */
export const threadList = useCasePluginOf("threadList", {
	description: `The last ${MAX_THREADS} threads of the caller, the last written to first.`,
	requires: {
		plugins: ["message"],
		reads: { "repository.thread": ["owner", "lastMessageAt"] },
	},
	compile: (target, options) => {
		const { base, repository, thread } = chatOf(target, options, "ThreadList", [
			"findMany",
		]);
		const item = threadFields(thread);
		return {
			...base,
			blueprint: none,
			response: blueprintOf(() => ({ items: listOf(item) })),
			dependencies: { threads: repository },
			steps: [
				{
					find: "threads.findMany",
					args: [
						{
							where: { owner: "$context.userId" },
							orderBy: [{ key: "lastMessageAt", direction: "desc" }],
							limit: MAX_THREADS,
						},
					],
					as: "found",
				},
				{
					run: "view",
					fn: (found: readonly Row[]) => ({ items: found.map(threadView) }),
					args: ["$found"],
					as: "view",
				},
				{ return: "$view" },
			],
		};
	},
});

/** A thread of the caller. */
export const threadGet = useCasePluginOf("threadGet", {
	description: "The thread of an id, for the caller it belongs to.",
	requires: {
		plugins: ["message"],
		reads: { "repository.thread": ["owner"] },
	},
	compile: (target, options) => {
		const { base, byId, repository, thread } = chatOf(
			target,
			options,
			"ThreadGet",
			["findMany"],
		);
		return {
			...base,
			blueprint: byId,
			response: itemOf(thread),
			dependencies: { threads: repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				...ownThread,
				{ run: "view", fn: one, args: ["$thread"], as: "view" },
				{ return: "$view" },
			],
		};
	},
});

/** The messages of a thread of the caller. */
export const threadMessages = useCasePluginOf("threadMessages", {
	description: `The last ${MAX_MESSAGES} messages of a thread of the caller, the oldest first.`,
	requires: {
		actions: ["findMany"],
		plugins: ["message"],
		reads: {
			repository: ["thread", "position"],
			"repository.thread": ["owner"],
		},
	},
	compile: (target, options) => {
		const { base, byId, repository } = chatOf(
			target,
			options,
			"ThreadMessages",
			["findMany"],
		);
		const item = messageFields(target);
		return {
			...base,
			blueprint: byId,
			response: blueprintOf(() => ({ items: listOf(item) })),
			dependencies: { threads: repository, messages: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				...ownThread,
				{
					find: "messages.findMany",
					args: [
						{
							where: { thread: "$input.threadId" },
							orderBy: [{ key: "position", direction: "desc" }],
							limit: MAX_MESSAGES,
						},
					],
					as: "messages",
				},
				{
					run: "view",
					fn: (messages: readonly Row[]) => ({
						items: messages.map(messageView).reverse(),
					}),
					args: ["$messages"],
					as: "view",
				},
				{ return: "$view" },
			],
		};
	},
});

/** Changes the title of a thread of the caller. */
export const threadRename = useCasePluginOf("threadRename", {
	description: "Changes the title of a thread of the caller.",
	requires: {
		plugins: ["message"],
		reads: { "repository.thread": ["owner"] },
	},
	compile: (target, options) => {
		const { base, repository, thread } = chatOf(
			target,
			options,
			"ThreadRename",
			["findMany", "patchMany"],
		);
		const id = thread.field("id").field;
		return {
			...base,
			blueprint: blueprintOf(() => ({ threadId: id, title })),
			response: itemOf(thread),
			dependencies: { threads: repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{
					patchMany: "threads",
					where: OWN,
					set: { title: "$input.title" },
					limit: 1,
					as: "renamed",
				},
				{ run: "written", fn: written, args: ["$renamed"] },
				...ownThread,
				{ run: "view", fn: one, args: ["$thread"], as: "view" },
				{ return: "$view" },
			],
		};
	},
});

/**
 * Removes the messages of a thread, then the thread, so that a failure in
 * between leaves a thread that can be removed again.
 */
export const threadDelete = useCasePluginOf("threadDelete", {
	description: "Removes a thread of the caller, with its messages.",
	requires: {
		actions: ["findMany", "deleteMany"],
		plugins: ["message"],
		reads: { repository: ["thread"], "repository.thread": ["owner"] },
	},
	compile: (target, options) => {
		const { base, byId, repository } = chatOf(target, options, "ThreadDelete", [
			"findMany",
			"deleteMany",
		]);
		return {
			...base,
			blueprint: byId,
			response: none,
			dependencies: { threads: repository, messages: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				...ownThread,
				{
					run: "emptied",
					fn: async (threadId: unknown, { dependencies }: RunOptions) => {
						const messages = dependencies.messages as Messages;
						for (;;) {
							const found = await messages.findMany({
								where: { thread: threadId },
								limit: DELETED,
							});
							if (found.length === 0) return;
							await messages.deleteMany({
								where: { id: { in: found.map(({ id }) => id) } },
								limit: DELETED,
							});
						}
					},
					args: ["$input.threadId"],
				},
				{ deleteMany: "threads", where: OWN, limit: 1 },
				{ return: {} },
			],
		};
	},
});
