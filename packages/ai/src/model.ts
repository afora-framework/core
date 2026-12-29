import type { AnyBlueprint } from "@afora/core";
import { Admitted, type Meter, meterOf } from "./budget";
import {
	InvalidModelDeclaration,
	ModelAborted,
	ModelAnswerCut,
	ModelOutputInvalid,
	ModelRefused,
	ModelTransportFailed,
	ModelTurnsReached,
	UnknownModel,
} from "./exceptions";
import { offeredOf, resultsOf } from "./loop";
import { correctionOf, type OutputShape, outputShapeOf } from "./output";
import type {
	GenerateOptions,
	ModelAnswer,
	ModelBackend,
	ModelBudget,
	ModelCaller,
	ModelCallerLimits,
	ModelLimits,
	ModelMessage,
	ModelOutput,
	ModelReply,
	ModelRequest,
	ModelService,
	ModelStream,
	ModelStreamPart,
	ModelTool,
	ModelToolCall,
	ModelUsage,
	StreamOptions,
} from "./types";

/** What `modelOf` takes. */
export interface ModelDeclaration<Alias extends string, Entry> {
	/** The name of the provider. */
	readonly name: string;
	/** What each alias of the application stands for, as the backend reads it. */
	readonly models: Readonly<Record<Alias, Entry>>;
	readonly backend: ModelBackend<Entry>;
	/** The limits of each caller. They need `scope`. */
	readonly limits?: ModelCallerLimits;
	/** Where their counts live. {@link memoryModelBudget} of the process by default. */
	readonly budget?: ModelBudget;
	/** The scope of the service: who `limits` count, and what traces the calls. */
	readonly scope?: ModelCaller;
}

const SOURCE = "modelOf";
const MAX_TOKENS = 1024;
const RETRIES = 1;
const TURNS = 5;
/** Calls of tools a reply may ask for: more are not a reply to run. */
const CALLS = 32;
const RANGES = {
	maxTokens: [1, Number.MAX_SAFE_INTEGER],
	retries: [0, 5],
	turns: [1, 50],
} as const;
const ENDS: readonly unknown[] = [
	"stop",
	"tools",
	"length",
	"refusal",
	"schema",
];

const invalid = (reason: string) =>
	new InvalidModelDeclaration({ source: SOURCE, details: { reason } });

const transportFailed = (code: string, status?: number) =>
	new ModelTransportFailed({
		source: SOURCE,
		details: status === undefined ? { code } : { status, code },
	});

/**
 * Errors of a backend of the package itself that come out as they are: they
 * hold nothing of a call. Not exported by the entries.
 */
export const ownErrors = new WeakSet<object>();

/**
 * What a backend threw, as a `ModelTransportFailed` with its status and code
 * only: its message, cause and fields can hold the prompt, the answer or the
 * key. A code is kept only when it is short, of letters, digits, `_` and `-`,
 * and starts with a letter.
 */
function failureOf(error: unknown) {
	if (ownErrors.has(error as object)) return error;
	const thrown = (error ?? {}) as {
		readonly status?: unknown;
		readonly code?: unknown;
		readonly details?: { readonly status?: unknown; readonly code?: unknown };
	};
	const from =
		error instanceof ModelTransportFailed ? (thrown.details ?? {}) : thrown;
	const code =
		typeof from.code === "string" &&
		/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(from.code)
			? from.code
			: "request_failed";
	const status =
		Number.isInteger(from.status) &&
		(from.status as number) >= 100 &&
		(from.status as number) <= 599
			? (from.status as number)
			: undefined;
	return transportFailed(code, status);
}

/**
 * `work`, or `ModelAborted` as soon as `signal` aborts, whether the backend
 * listens to it or not. What the backend throws comes out as
 * `ModelTransportFailed`.
 */
function guarded<Value>(
	signal: AbortSignal | undefined,
	work: () => PromiseLike<Value>,
): Promise<Value> {
	return new Promise((resolve, reject) => {
		const aborted = () => new ModelAborted({ source: SOURCE });
		if (signal?.aborted) return reject(aborted());
		const onAbort = () => reject(aborted());
		signal?.addEventListener("abort", onAbort, { once: true });
		new Promise<Value>((done) => done(work())).then(
			(value) => {
				signal?.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error) => {
				signal?.removeEventListener("abort", onAbort);
				reject(signal?.aborted ? aborted() : failureOf(error));
			},
		);
	});
}

const isCount = (value: unknown) =>
	Number.isFinite(value) && Number(value) >= 0;

/** Whether each call has a name and an id of its own, so that each is answered once. */
function areCalls(calls: readonly ModelToolCall[]): boolean {
	const ids = new Set<string>();
	return calls.every((call) => {
		const { id, name } = call ?? {};
		if (typeof id !== "string" || id === "" || ids.has(id)) return false;
		ids.add(id);
		return typeof name === "string";
	});
}

/** `reply` when it has the shape of one. */
function checked(reply: ModelReply): ModelReply {
	if (
		typeof reply?.text !== "string" ||
		typeof reply.model !== "string" ||
		!Array.isArray(reply.toolCalls) ||
		!ENDS.includes(reply.end) ||
		!isCount(reply.usage?.inputTokens) ||
		!isCount(reply.usage.outputTokens) ||
		(reply.usage.cost !== undefined && !isCount(reply.usage.cost)) ||
		!areCalls(reply.toolCalls)
	) {
		throw transportFailed("invalid_reply");
	}
	return reply;
}

/**
 * Throws what the end of `reply` stands for, when it is not an answer.
 * `usage` is what the call spent, this request included.
 */
function ensureAnswer({ end }: ModelReply, usage: ModelUsage): void {
	if (end === "refusal") throw new ModelRefused({ source: SOURCE });
	if (end === "length") {
		throw new ModelAnswerCut({ source: SOURCE, details: { usage } });
	}
	if (end === "schema") {
		throw new ModelOutputInvalid({
			source: SOURCE,
			details: {
				usage,
				issues: [
					{
						path: [],
						code: "schema_enforcement_failed",
						message: "The provider could not hold the answer to the schema.",
					},
				],
			},
		});
	}
}

/**
 * The tools `reply` asks to run, none when it is an answer. `offered` says
 * whether the call gave any: without them, none can be run.
 */
function callsOf(
	{ end, toolCalls }: ModelReply,
	offered: boolean,
): readonly ModelToolCall[] {
	if (end !== "tools" && toolCalls.length === 0) return [];
	if (!offered) throw transportFailed("unexpected_tool_calls");
	if (toolCalls.length === 0) throw transportFailed("invalid_reply");
	if (toolCalls.length > CALLS) throw transportFailed("too_many_tool_calls");
	return toolCalls.map(({ id, name, input }) => ({ id, name, input }));
}

/** The tokens of `total`, when there is one, and of `usage`. */
function sumOf(total: ModelUsage | undefined, usage: ModelUsage): ModelUsage {
	const cost =
		total?.cost === undefined && usage.cost === undefined
			? undefined
			: (total?.cost ?? 0) + (usage.cost ?? 0);
	return {
		inputTokens: (total?.inputTokens ?? 0) + usage.inputTokens,
		outputTokens: (total?.outputTokens ?? 0) + usage.outputTokens,
		...(cost === undefined ? {} : { cost }),
	};
}

/** The answer of a call whose last reply is `reply`, after `turns` requests. */
function answerOf<Value>(
	reply: ModelReply,
	output: Value,
	usage: ModelUsage,
	turns: number,
	before: readonly ModelMessage[] = [],
): ModelAnswer<Value> {
	const { text, model } = reply;
	return {
		output,
		text,
		model,
		usage,
		turns,
		messages: [...before, { role: "assistant", content: text }],
	};
}

/** What the loop of a call takes: a stream only asks and reads in another way. */
interface Loop<Entry> {
	readonly request: ModelRequest<Entry>;
	readonly offered: ReadonlyMap<string, ModelTool>;
	readonly retries: number;
	/** The requests a tool loop may make; not read without tools. */
	readonly turns: number;
	/** One request to the provider. */
	ask(request: ModelRequest<Entry>): Promise<ModelReply>;
	/** What holds the limits of the caller around each request. */
	readonly meter: Meter;
	/** The value of a final text, or why it is refused. */
	read(text: string): ReturnType<OutputShape["read"]>;
	onTool?(name: string): void;
}

/** Asks until the model answers: its tools are run and their results sent back. */
async function loopOf<Entry, Value>({
	request: first,
	offered,
	retries,
	turns: most,
	ask,
	meter,
	read,
	onTool,
}: Loop<Entry>): Promise<ModelAnswer<Value>> {
	let request = first;
	// Without tools there is no loop: only `retries` bounds the requests.
	const last = offered.size > 0 ? most : Number.POSITIVE_INFINITY;
	const added: ModelMessage[] = [];
	let usage: ModelUsage | undefined;
	let corrections = 0;
	for (let turns = 1; ; turns++) {
		const reply = await meter(request, () => ask(request));
		usage = sumOf(usage, reply.usage);
		ensureAnswer(reply, usage);
		const calls = callsOf(reply, offered.size > 0);
		if (calls.length > 0) {
			// Nobody would read what these tools give: they are not run.
			if (turns >= last) {
				throw new ModelTurnsReached({
					source: SOURCE,
					details: { turns: last, usage },
				});
			}
			const asked: ModelMessage = {
				role: "assistant",
				content: reply.text,
				toolCalls: calls,
			};
			const results = await resultsOf(calls, offered, request.signal, onTool);
			added.push(asked, ...results);
			request = {
				...request,
				messages: [...request.messages, asked, ...results],
			};
			continue;
		}
		const given = read(reply.text);
		if ("value" in given) {
			return answerOf(reply, given.value as Value, usage, turns, added);
		}
		if (corrections >= retries || turns >= last) {
			throw new ModelOutputInvalid({
				source: SOURCE,
				details: { issues: given.kept, usage },
			});
		}
		corrections++;
		request = {
			...request,
			messages: [...request.messages, ...correctionOf(reply.text, given.told)],
		};
	}
}

/** A text is its own value. */
const asText = (text: string) => ({ value: text });

/**
 * A `ModelService` over `backend`, which only makes one request: what a call
 * may ask, its aliases and its errors are here. An adapter for a provider is
 * a backend.
 *
 * With `tools`, a call is a loop: the model asks for tools, at most 32 in one
 * reply (more are `ModelTransportFailed`, and none runs), they run one by one, their results go back, until it answers. Each result is sent as a
 * tool result, cut at 20,000 characters. `limits.turns` bounds the requests of
 * such a loop, 5 by default: past it, `ModelTurnsReached`, and the tools of
 * the last request are not run. An abort lets no other tool start; one that
 * started is waited for and is not undone.
 *
 * `stream` makes the same loop. Its parts are the text of every turn, in
 * order, and the name of each tool as it starts. `answer.text` is the text of
 * the last turn, as in `generate`: what the model wrote before a call of a
 * tool is in the parts and in `answer.messages`, not in `answer.text`.
 *
 * In a traced application, a `scope` gives each call one span, `ai.generate`
 * or `ai.stream`, with the provider, the alias, and what the answer tells of
 * model, tokens and turns: counts and names, never a text.
 *
 * With `limits`, each request to the provider is counted for the caller the
 * `scope` says: one call, and the tokens of the request (its input estimated
 * as one token for each character outside Latin-1 and a third for each other
 * one, plus `maxTokens`), settled with the usage of the reply. A reply with
 * text or tool calls and no output tokens gives nothing back. Input above the
 * estimate passes a limit by the difference: of one request when calls run one
 * after another, and of each one in flight when they run in parallel, since all
 * reserve before any settles. A request that was sent and gave no reply stays reserved until the
 * window ends. Past a limit, `ModelLimitReached`; the tools already run are
 * not undone. Without the value a limit counts by, `Forbidden`.
 *
 * `limits.maxTokens` bounds the output of one request (1024 by default),
 * `limits.retries` the requests made again for an invalid output (1 by
 * default), and `limits.turns` all the requests of a tool loop, retries
 * included.
 *
 * @throws {@link InvalidModelDeclaration} without a name, an alias or a backend.
 *
 * @experimental
 */
export function modelOf<Alias extends string, Entry = unknown>(
	declaration: ModelDeclaration<Alias, Entry>,
): ModelService<Alias> {
	const { name, models, backend } = declaration ?? {};
	if (typeof name !== "string" || name === "") {
		throw invalid("Expected the name of the provider.");
	}
	if (typeof models !== "object" || models === null || Array.isArray(models)) {
		throw invalid("Expected `models` to be an object of aliases.");
	}
	const entries = new Map(Object.entries(models) as [string, Entry][]);
	if (entries.size === 0) throw invalid("Expected at least one alias.");
	for (const [alias, entry] of entries) {
		if (alias === "" || entry === undefined || entry === null) {
			throw invalid("Expected every alias to have a name and a model.");
		}
	}
	if (
		typeof backend?.request !== "function" ||
		typeof backend.stream !== "function"
	) {
		throw invalid("Expected a backend with `request` and `stream`.");
	}
	const aliases = Object.freeze([...entries.keys()] as Alias[]);
	const meter = meterOf(
		name,
		declaration.limits,
		declaration.budget,
		declaration.scope,
	);

	/**
	 * `call` in the span of one call, when the scope traces: what was asked for
	 * at its start, what the answer tells at its end, or the name of its error.
	 */
	async function spanned<Value>(
		operation: "generate" | "stream",
		alias: unknown,
		call: () => Promise<ModelAnswer<Value>>,
	): Promise<ModelAnswer<Value>> {
		const span = declaration.scope?.startSpan?.(`ai.${operation}`, {
			"afora.model.provider": name,
			// An alias that is not declared is text of the caller: left out.
			...(entries.has(alias as string)
				? { "afora.model.alias": alias as string }
				: {}),
		});
		try {
			const answer = await call();
			const { usage } = answer;
			span?.end({
				"afora.model.id": answer.model,
				"afora.model.input_tokens": usage.inputTokens,
				"afora.model.output_tokens": usage.outputTokens,
				...(usage.cost === undefined ? {} : { "afora.model.cost": usage.cost }),
				// Any other end is an error.
				"afora.model.end": "stop",
				"afora.model.turns": answer.turns,
			});
			return answer;
		} catch (error) {
			span?.fail(error);
			throw error;
		}
	}

	/** The request of a call, once everything it asks but `output` was accepted. */
	function requestOf(
		options: Omit<StreamOptions, "output">,
		tools: ReadonlyMap<string, ModelTool>,
	): ModelRequest<Entry> {
		const entry = entries.get(options.model);
		if (entry === undefined) {
			throw new UnknownModel({
				source: SOURCE,
				details: { alias: String(options.model).slice(0, 64) },
			});
		}
		const limits: unknown = options.limits;
		if (
			limits !== undefined &&
			(typeof limits !== "object" ||
				limits === null ||
				Object.keys(limits).some((key) => !Object.hasOwn(RANGES, key)))
		) {
			// A misspelled limit would leave the default, unseen.
			throw invalid("Expected `limits` to hold maxTokens, retries and turns.");
		}
		for (const key of Object.keys(RANGES) as (keyof ModelLimits)[]) {
			const value = options.limits?.[key];
			const [min, max] = RANGES[key];
			if (
				value !== undefined &&
				!(Number.isInteger(value) && value >= min && value <= max)
			) {
				throw invalid(
					`Expected \`limits.${key}\` to be an integer from ${min} to ${max}.`,
				);
			}
		}
		const { system, messages, signal } = options;
		return {
			entry,
			...(system === undefined ? {} : { system }),
			messages,
			tools: Object.freeze([...tools.values()]),
			maxTokens: options.limits?.maxTokens ?? MAX_TOKENS,
			...(signal === undefined ? {} : { signal }),
		};
	}

	/** The reply of a stream, giving each part of its text to `onText`. */
	async function streamed(
		request: ModelRequest<Entry>,
		onText: (text: string) => void,
	): Promise<ModelReply> {
		const { signal } = request;
		let parts: ReturnType<typeof iteratorOf> | undefined;
		const iteratorOf = () => backend.stream(request)[Symbol.asyncIterator]();
		try {
			for (;;) {
				const step = await guarded(signal, () => {
					parts ??= iteratorOf();
					return parts.next();
				});
				if (step.done) throw transportFailed("no_reply");
				const part = step.value;
				// `in` throws for what is not an object, and names it in its message.
				if (typeof part !== "object" || part === null) {
					throw transportFailed("invalid_reply");
				}
				if ("reply" in part) return checked(part.reply);
				if (typeof part.text !== "string") {
					throw transportFailed("invalid_reply");
				}
				onText(part.text);
			}
		} finally {
			// Not awaited: a backend that ignores the abort would never end it.
			parts?.return?.().then(undefined, () => {});
		}
	}

	return Object.freeze({
		provider: name,
		models: aliases,
		generate<Output extends AnyBlueprint | undefined>(
			options: GenerateOptions<Output, Alias>,
		): Promise<ModelAnswer<ModelOutput<Output>>> {
			return spanned("generate", options?.model, async () => {
				const offered = offeredOf(options.tools);
				let request = requestOf(options, offered);
				const { output, limits } = options;
				const shape = output === undefined ? undefined : outputShapeOf(output);
				if (output !== undefined) {
					if (shape === undefined) {
						throw invalid("Expected `output` to be a blueprint.");
					}
					backend.check?.(shape.schema, request.entry);
					request = { ...request, schema: shape.schema };
				}
				return loopOf<Entry, ModelOutput<Output>>({
					request,
					offered,
					retries: limits?.retries ?? RETRIES,
					turns: limits?.turns ?? TURNS,
					meter: await meter(),
					ask: async (asked) =>
						checked(await guarded(asked.signal, () => backend.request(asked))),
					read: shape ? shape.read : asText,
				});
			});
		},
		stream(options: StreamOptions<Alias>): ModelStream {
			// The answer is read as it comes, whether or not anybody iterates.
			// Leaving an iteration early aborts it: what nobody reads still costs.
			const left = new AbortController();
			const received: ModelStreamPart[] = [];
			const waiting: (() => void)[] = [];
			let done = false;
			const wake = () => {
				for (const resume of waiting.splice(0)) resume();
			};
			const answer = spanned("stream", options?.model, async () => {
				try {
					const offered = offeredOf(options.tools);
					const request = requestOf(options, offered);
					if ((options as { readonly output?: unknown }).output !== undefined) {
						throw invalid("`stream` takes no `output`.");
					}
					const signal = request.signal
						? AbortSignal.any([request.signal, left.signal])
						: left.signal;
					const push = (part: ModelStreamPart) => {
						received.push(part);
						wake();
					};
					const admitted = (
						options as { readonly [Admitted]?: () => Promise<void> }
					)[Admitted];
					const metered = await meter();
					return await loopOf<Entry, string>({
						request: { ...request, signal },
						offered,
						retries: 0,
						turns: options.limits?.turns ?? TURNS,
						meter: (asked, send) => metered(asked, send, admitted),
						ask: (asked) =>
							streamed(asked, (text) => push({ type: "text", text })),
						read: asText,
						onTool: (tool) => push({ type: "tool", name: tool }),
					});
				} finally {
					done = true;
					wake();
				}
			});
			// A caller that only iterates gets the error from the iteration.
			answer.catch(() => {});
			// Not a generator: its `return` would wait for the part being awaited.
			const iterator = (): AsyncIterator<ModelStreamPart, undefined> => {
				let next = 0;
				let closed = false;
				const end = { done: true, value: undefined } as const;
				const leave = () => {
					closed = true;
					if (!done) left.abort();
					wake();
				};
				return {
					async next() {
						while (!closed) {
							if (next < received.length) {
								const value = received[next++] as ModelStreamPart;
								return { done: false, value };
							}
							if (done) {
								closed = true;
								await answer;
								break;
							}
							await new Promise<void>((resume) => waiting.push(resume));
						}
						return end;
					},
					async return() {
						leave();
						return end;
					},
					async throw(error) {
						leave();
						throw error;
					},
				};
			};
			return { answer, [Symbol.asyncIterator]: iterator };
		},
	}) as ModelService<Alias>;
}
