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
import { hold } from "./mark";
import { MAX_TEXT } from "./records";
import { type Target, threadsOf } from "./target";
import { messageFields, messageView, type Row } from "./views";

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
				const held = await hold(dependencies.threads, threadId, userId, () => ({
					lastMessageAt: new Date().toISOString(),
				}));
				let said = "";
				let keep: (() => Promise<void>) | undefined;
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
					const reply = (complete: boolean) =>
						({
							role: "assistant",
							text: said.slice(0, MAX_TEXT),
							status:
								complete && said.length <= MAX_TEXT ? "complete" : "incomplete",
						}) as const;
					keep = async () => {
						if (said !== "") await store(reply(false));
					};
					for await (const part of call) {
						if (part.type !== "text") continue;
						said += part.text;
						yield { text: part.text };
					}
					const { usage } = await call.answer;
					// From here the answer is stored whole, or not at all.
					keep = undefined;
					const answer = await store({
						...reply(true),
						usage: {
							inputTokens: usage.inputTokens,
							outputTokens: usage.outputTokens,
						},
					});
					return { item: messageView(answer) };
				} finally {
					// A failure, an abort or a part that was not taken: what arrived is
					// kept, by a write that takes no signal. One that fails does not
					// take the place of the error of the call.
					await keep?.().catch(() => {});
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
