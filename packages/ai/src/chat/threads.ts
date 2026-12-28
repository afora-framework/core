/** The use cases that read and manage a thread. */
import {
	blueprintOf,
	listOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { OWN, ownThread, written } from "./access";
import { ThreadBusy } from "./exceptions";
import { FREE, hold, type Threads } from "./mark";
import { MAX_TITLE } from "./records";
import { type Target, tenantOf, threadsOf } from "./target";
import {
	messageFields,
	messageView,
	type Row,
	threadFields,
	threadView,
} from "./views";

/** The most a page of `threadList` or `threadMessages` has. */
const MAX_PAGE = 100;
/** The most messages one write of `threadDelete` removes. */
const DELETED = 500;

type Options = Readonly<Record<string, unknown>>;

interface Messages {
	findMany(query: object): Promise<readonly Row[]>;
	deleteMany(write: object): Promise<unknown>;
}

interface Removes {
	deleteMany(write: object): Promise<unknown>;
}

interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The inputs of the use cases. */
const Inputs = blueprintOf((ctx) => ({
	limit: ctx.optional.integer({ min: 1, max: MAX_PAGE }),
	after: ctx.optional.string,
	title: ctx.string({ min: 1, max: MAX_TITLE }),
	userId: ctx.string({ min: 1 }),
}));
const { title, userId, limit, after } = Inputs.properties;
const next = after;
const count = blueprintOf((ctx) => ({ value: ctx.integer })).properties.value;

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

/** A page of a repository, as `findCursor` gives it. */
interface Page {
	readonly items: readonly Row[];
	readonly limit: number;
	readonly next?: string | undefined;
}

/** The answer of a page, each of its items as `view` shows it. */
const paged =
	(view: (row: Row) => object) =>
	({ items, limit: size, next: cursor }: Page) => ({
		items: items.map(view),
		limit: size,
		...(cursor === undefined ? {} : { next: cursor }),
	});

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
	description:
		"A page of the threads of the caller, the last written to first: { items, limit, next }.",
	requires: {
		plugins: ["message"],
		reads: { "repository.thread": ["owner", "lastMessageAt"] },
	},
	compile: (target, options) => {
		const { base, repository, thread } = chatOf(target, options, "ThreadList", [
			"findCursor",
		]);
		const item = threadFields(thread);
		return {
			...base,
			blueprint: blueprintOf(() => ({ limit, after })),
			response: blueprintOf(() => ({
				items: listOf(item),
				limit: count,
				next,
			})),
			dependencies: { threads: repository },
			steps: [
				{
					find: "threads.findCursor",
					args: [
						{
							where: { owner: "$context.userId" },
							orderBy: [{ key: "lastMessageAt", direction: "desc" }],
							limit: "$input.limit",
							after: "$input.after",
						},
					],
					as: "page",
				},
				{ run: "view", fn: paged(threadView), args: ["$page"], as: "view" },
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
	description:
		"A page of the messages of a thread of the caller, the newest first: { items, limit, next }.",
	requires: {
		actions: ["findCursor"],
		plugins: ["message"],
		reads: {
			repository: ["thread", "position"],
			"repository.thread": ["owner"],
		},
	},
	compile: (target, options) => {
		const { base, repository, thread } = chatOf(
			target,
			options,
			"ThreadMessages",
			["findMany"],
		);
		const threadId = thread.field("id").field;
		const item = messageFields(target);
		return {
			...base,
			blueprint: blueprintOf(() => ({ threadId, limit, after })),
			response: blueprintOf(() => ({
				items: listOf(item),
				limit: count,
				next,
			})),
			dependencies: { threads: repository, messages: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				...ownThread,
				{
					find: "messages.findCursor",
					args: [
						{
							where: { thread: "$input.threadId" },
							orderBy: [{ key: "position", direction: "desc" }],
							limit: "$input.limit",
							after: "$input.after",
						},
					],
					as: "page",
				},
				{ run: "view", fn: paged(messageView), args: ["$page"], as: "view" },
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
 * Holds the thread, removes its messages in batches and the thread last, so
 * that a failure in between leaves a thread that can be removed again, and no
 * message is ever left without one.
 */
export const threadDelete = useCasePluginOf("threadDelete", {
	description:
		"Removes a thread of the caller, with its messages; a 409 while one is being answered.",
	requires: {
		actions: ["findMany", "deleteMany"],
		plugins: ["message"],
		reads: {
			repository: ["thread"],
			"repository.thread": ["owner", "busyUntil"],
		},
	},
	compile: (target, options) => {
		const { base, byId, repository } = chatOf(target, options, "ThreadDelete", [
			"findMany",
			"patchMany",
			"deleteMany",
		]);
		return {
			...base,
			blueprint: byId,
			response: none,
			dependencies: { threads: repository, messages: target.repository },
			errors: [UseCaseEntityNotFound, ThreadBusy],
			steps: [
				{
					run: "removed",
					fn: async (
						threadId: unknown,
						owner: string,
						{ dependencies }: RunOptions,
					) => {
						const threads = dependencies.threads as Threads & Removes;
						const messages = dependencies.messages as Messages;
						const held = await hold(threads, threadId, owner);
						try {
							for (;;) {
								const found = await messages.findMany({
									where: { thread: threadId },
									limit: DELETED,
								});
								if (found.length === 0) break;
								await messages.deleteMany({
									where: { id: { in: found.map(({ id }) => id) } },
									limit: DELETED,
								});
							}
							await threads.deleteMany({
								where: { id: threadId, owner },
								limit: 1,
							});
						} finally {
							await held.release();
						}
					},
					args: ["$input.threadId", "$context.userId"],
				},
				{ return: {} },
			],
		};
	},
});
