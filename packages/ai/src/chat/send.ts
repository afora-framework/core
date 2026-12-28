/**
 * `messageSend`: stores the message of the caller, asks the model with the
 * history of the thread and answers in parts. It is not in a transaction,
 * since a use case that answers in parts takes none: each write stands by
 * itself, and a mark on the thread keeps a second call out meanwhile.
 */
import {
	blueprintOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { Model } from "../index";
import type { ModelService } from "../types";
import { ownThreadOf } from "./access";
import { ThreadBusy } from "./exceptions";
import { type HistoryRule, historyOf, LAST, type Said } from "./history";
import { MAX_TEXT } from "./records";
import { type Target, threadsOf } from "./target";
import { messageFields, messageView, type Row } from "./views";

/** How long the mark of a call holds a thread, unless the call renews it. */
const BUSY = 120_000;
/** How often a call that answers renews its mark. */
const RENEW = 30_000;
/** A mark that holds nothing. */
export const FREE = "1970-01-01T00:00:00.000Z";

interface Threads {
	findMany(query: object): Promise<readonly Row[]>;
	patchMany(write: object): Promise<{ readonly count: number }>;
}

interface Messages {
	findMany(query: object): Promise<readonly Row[]>;
	create(message: object): Promise<Row>;
}

interface Options {
	readonly model?: unknown;
	readonly system?: () => string;
	readonly history?: HistoryRule;
	readonly name?: unknown;
}

const now = (): string => new Date().toISOString();

/**
 * Holds `threadId` for this call, or refuses with `ThreadBusy`, and renews the
 * mark until `release`. Every write of the mark is conditional on the one
 * this call wrote, so it never ends that of another.
 */
async function hold(
	threads: Threads,
	threadId: unknown,
	owner: string,
): Promise<{ release(): Promise<void> }> {
	const until = () => new Date(Date.now() + BUSY).toISOString();
	const set = async (where: object, values: object): Promise<boolean> =>
		(
			await threads.patchMany({
				where: { id: threadId, owner, ...where },
				set: values,
				limit: 1,
			})
		).count === 1;
	let mark = until();
	const at = now();
	if (
		!(await set(
			{ busyUntil: { lte: at } },
			{ busyUntil: mark, lastMessageAt: at },
		))
	) {
		throw new ThreadBusy({ source: "messageSend" });
	}
	let renewing = Promise.resolve();
	const timer = setInterval(() => {
		renewing = renewing.then(async () => {
			const next = until();
			// One that fails leaves the mark as it was, to expire by itself.
			const renewed = await set({ busyUntil: mark }, { busyUntil: next }).catch(
				() => false,
			);
			if (renewed) mark = next;
		});
	}, RENEW);
	return {
		async release() {
			clearInterval(timer);
			await renewing;
			await set({ busyUntil: mark }, { busyUntil: FREE, lastMessageAt: now() });
		},
	};
}

export const messageSend = useCasePluginOf("messageSend", {
	description:
		"Sends a message to a thread of the caller and answers it with the model, in parts.",
	requires: {
		actions: ["findMany", "create"],
		plugins: ["message"],
		reads: {
			repository: ["thread", "position"],
			"repository.thread": ["owner", "busyUntil"],
		},
	},
	compile: (target, given) => {
		const {
			model: alias,
			system,
			history = {},
			name,
			// The rest are settings of the use case.
			...settings
		} = given as Options & Record<string, unknown>;
		if (typeof alias !== "string") {
			target.unavailable("it needs the option model, an alias of the service");
		}
		const threads = threadsOf(target, ["findMany", "patchMany"]);
		return {
			...settings,
			name: (name as string | undefined) ?? `MessageSend${target.entityName}`,
			blueprint: inputOf(threads.thread),
			response: blueprintOf(() => ({ item: messageFields(target) })),
			parts: blueprintOf((ctx) => ({ text: ctx.string })),
			context: blueprintOf((ctx) => ({ userId: ctx.string({ min: 1 }) })),
			dependencies: {
				threads: threads.repository,
				messages: target.repository,
				model: Model,
			},
			errors: [UseCaseEntityNotFound, ThreadBusy],
			async *stream(input, { dependencies, context, signal }) {
				const { threadId, text } = input as { threadId: unknown; text: string };
				const { userId } = context as { userId: string };
				const messages = dependencies.messages as Messages;
				const service = dependencies.model as ModelService;
				await ownThreadOf(dependencies.threads, threadId, userId);
				const held = await hold(dependencies.threads, threadId, userId);
				try {
					// Read again under the mark: what a call before this one left.
					const thread = await ownThreadOf(
						dependencies.threads,
						threadId,
						userId,
					);
					const before = await messages.findMany({
						where: { thread: threadId },
						orderBy: [{ key: "position", direction: "desc" }],
						limit: history.last ?? LAST,
					});
					let position = Number(before[0]?.position ?? 0);
					const store = (values: Said & Record<string, unknown>) => {
						position += 1;
						const { scope } = target;
						return messages.create(
							new (target.entity as never as new (values: object) => object)({
								...(scope === undefined
									? {}
									: {
											[scope.key]: (context as Record<string, unknown>)[
												scope.context
											],
										}),
								thread,
								position,
								threadPosition: `${thread.id}:${position}`,
								...values,
							}),
						);
					};
					const asked = {
						role: "user",
						text,
						status: "complete",
					} as const;
					await store(asked);
					const call = service.stream({
						model: alias as string,
						messages: historyOf(
							[asked, ...(before as unknown as Said[])],
							history,
							history.summary === true
								? (thread.summary as string | undefined)
								: undefined,
						),
						...(system === undefined ? {} : { system: system() }),
						signal,
					});
					let said = "";
					for await (const part of call) {
						if (part.type !== "text") continue;
						said += part.text;
						yield { text: part.text };
					}
					const { usage } = await call.answer;
					const answer = await store({
						role: "assistant",
						text: said.slice(0, MAX_TEXT),
						status: said.length > MAX_TEXT ? "incomplete" : "complete",
						usage: {
							inputTokens: usage.inputTokens,
							outputTokens: usage.outputTokens,
						},
					});
					return { item: messageView(answer) };
				} finally {
					await held.release();
				}
			},
		};
	},
});

/** `{ threadId, text }`, with the `id` of the thread. */
const inputOf = (thread: Target) =>
	blueprintOf((ctx) => ({
		threadId: thread.field("id").field,
		text: ctx.string({ min: 1, max: MAX_TEXT }),
	}));
