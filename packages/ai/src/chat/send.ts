/**
 * `messageSend`: stores the message of the caller, asks the model with the
 * history of the thread and answers in parts. It is not in a transaction,
 * since a use case that answers in parts takes none: each write stands by
 * itself, and a mark on the thread keeps a second call out meanwhile.
 */
import {
	blueprintOf,
	type EntityDuration,
	RepositoryUniqueViolation,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { Admitted } from "../budget";
import { ModelLimitReached } from "../exceptions";
import { Model } from "../index";
import type { ModelService } from "../types";
import { ownThreadOf } from "./access";
import { ThreadBusy } from "./exceptions";
import { type HistoryRule, historyOf, LAST, type Said } from "./history";
import { hold } from "./mark";
import { MAX_TEXT } from "./records";
import { type Target, threadsOf } from "./target";
import { ChatTools, listedTools } from "./tools";
import { messageFields, messageView, type Row } from "./views";

/** How many places a message tries before its call fails. */
const PLACES = 3;

interface Messages {
	findMany(query: object): Promise<readonly Row[]>;
	create(message: object): Promise<Row>;
}

interface Options {
	readonly model?: unknown;
	readonly system?: () => string;
	readonly history?: HistoryRule;
	readonly name?: unknown;
	readonly tools?: readonly string[];
	readonly maxTokens?: number;
	readonly maxTurns?: number;
	readonly messages?: readonly Limit[];
}

/** One limit of messages of the option `limits`. */
export interface Limit {
	readonly max: number;
	readonly window: EntityDuration;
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
			tools = [],
			maxTokens = 1024,
			maxTurns = 5,
			// The option `limits` of the formula: not the `limits` of a use case,
			// which it makes here, counted per caller.
			messages: limits,
			// The rest are settings of the use case.
			...settings
		} = given as Options & Record<string, unknown>;
		if (typeof alias !== "string") {
			target.unavailable("it needs the option model, an alias of the service");
		}
		// A text here would be shown by `describe()`: the formula holds it.
		if (system !== undefined && typeof system !== "function") {
			target.unavailable(
				'"system" is the option of the formula "message", and is not given to the use case',
			);
		}
		const threads = threadsOf(target, ["findMany", "patchMany"]);
		return {
			...settings,
			// Counted per caller, through an output, as the limits of a use case.
			...(limits === undefined
				? {}
				: {
						limits: limits.map(({ max, window }) => ({
							max,
							window,
							per: "subject" as const,
						})),
					}),
			name: (name as string | undefined) ?? `MessageSend${target.entityName}`,
			blueprint: inputOf(threads.thread),
			response: blueprintOf(() => ({ item: messageFields(target) })),
			parts: blueprintOf((ctx) => ({
				text: ctx.optional.string,
				tool: ctx.optional.string,
			})),
			context: blueprintOf((ctx) => ({ userId: ctx.string({ min: 1 }) })),
			dependencies: {
				threads: threads.repository,
				messages: target.repository,
				model: Model,
				...(tools.length === 0 ? {} : { chatTools: ChatTools }),
			},
			errors: [UseCaseEntityNotFound, ThreadBusy],
			async *stream(input, { dependencies, context, signal }) {
				const { threadId, text } = input as { threadId: unknown; text: string };
				const { userId } = context as { userId: string };
				const messages = dependencies.messages as Messages;
				const service = dependencies.model as ModelService;
				await ownThreadOf(dependencies.threads, threadId, userId);
				// Before anything is written: a tool that is missing stores nothing.
				// A tool is recorded when it starts, not when its part is taken: the
				// loop of the model goes ahead of who reads the answer.
				const used: string[] = [];
				const offered = (
					tools.length === 0
						? []
						: listedTools(dependencies.chatTools as never, tools)
				).map((tool) => ({
					...tool,
					run: (...given: Parameters<typeof tool.run>) => {
						used.push(tool.name);
						return tool.run(...given);
					},
				}));
				// Also before: a variable that is not set fails here.
				const instructions = system?.();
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
					const at = (values: Said & Record<string, unknown>) => {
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
					// A call whose mark was taken over finds its place taken: what it
					// has to store goes to the next free one.
					const store = async (
						values: Said & Record<string, unknown>,
					): Promise<Row> => {
						for (let tries = 1; ; tries++) {
							position += 1;
							try {
								return await at(values);
							} catch (error) {
								if (
									!(error instanceof RepositoryUniqueViolation) ||
									tries === PLACES
								) {
									throw error;
								}
								const [last] = await messages.findMany({
									where: { thread: threadId },
									orderBy: [{ key: "position", direction: "desc" }],
									limit: 1,
								});
								position = Number(last?.position ?? position);
							}
						}
					};
					const asked = {
						role: "user",
						text,
						status: "complete",
					} as const;
					// Stored once the limits of the model let the request through: one
					// they refuse leaves nothing.
					let kept: Promise<unknown> | undefined;
					const keepAsked = async () => {
						kept ??= store(asked);
						await kept;
					};
					const options = {
						[Admitted]: keepAsked,
						model: alias as string,
						messages: historyOf(
							[asked, ...(before as unknown as Said[])],
							history,
							history.summary === true
								? (thread.summary as string | undefined)
								: undefined,
						),
						...(instructions === undefined ? {} : { system: instructions }),
						...(offered.length === 0 ? {} : { tools: offered }),
						limits: { maxTokens, turns: maxTurns },
						signal,
					};
					const call = service.stream(options);
					const reply = (complete: boolean) => {
						// By characters, as the blueprint counts: never half of one.
						// A stream cut between two parts may end on half a pair.
						const whole = said.toWellFormed();
						const characters = [...whole];
						const fits = characters.length <= MAX_TEXT;
						return {
							role: "assistant",
							text: fits ? whole : characters.slice(0, MAX_TEXT).join(""),
							status: complete && fits ? "complete" : "incomplete",
							...(used.length === 0 ? {} : { tools: [...used] }),
						} as const;
					};
					keep = async () => {
						// A tool that ran may have changed something: its name is kept.
						if (said !== "" || used.length > 0) await store(reply(false));
					};
					try {
						for await (const part of call) {
							// A service of your own does not say when it admits a request.
							await keepAsked();
							if (part.type === "tool") {
								yield { tool: part.name };
							} else {
								said += part.text;
								yield { text: part.text };
							}
						}
					} catch (error) {
						// A failure of another kind keeps what was asked, as an answer
						// that never came.
						if (!(error instanceof ModelLimitReached)) {
							await keepAsked().catch(() => {});
						}
						throw error;
					}
					const { usage } = await call.answer;
					await keepAsked();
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
