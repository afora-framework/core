import type { AnyBlueprint } from "@afora/core";
import {
	InvalidModelDeclaration,
	ModelAborted,
	ModelAnswerCut,
	ModelOutputInvalid,
	ModelRefused,
	ModelTransportFailed,
	UnknownModel,
} from "./exceptions";
import { correctionOf, outputShapeOf } from "./output";
import type {
	GenerateOptions,
	ModelAnswer,
	ModelBackend,
	ModelLimits,
	ModelOutput,
	ModelReply,
	ModelRequest,
	ModelService,
	ModelStream,
	ModelStreamPart,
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
}

const SOURCE = "modelOf";
const MAX_TOKENS = 1024;
const RETRIES = 1;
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

/** `reply` when it has the shape of one. */
function checked(reply: ModelReply): ModelReply {
	if (
		typeof reply?.text !== "string" ||
		typeof reply.model !== "string" ||
		!Array.isArray(reply.toolCalls) ||
		!ENDS.includes(reply.end) ||
		!isCount(reply.usage?.inputTokens) ||
		!isCount(reply.usage.outputTokens) ||
		(reply.usage.cost !== undefined && !isCount(reply.usage.cost))
	) {
		throw transportFailed("invalid_reply");
	}
	return reply;
}

/** Throws what the end of `reply` stands for, when it is not an answer. */
function ensureAnswer({ end, toolCalls }: ModelReply): void {
	if (end === "refusal") throw new ModelRefused({ source: SOURCE });
	if (end === "length") throw new ModelAnswerCut({ source: SOURCE });
	if (end === "schema") {
		throw new ModelOutputInvalid({
			source: SOURCE,
			details: {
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
	// No tool was offered, so none can be run.
	if (end === "tools" || toolCalls.length > 0) {
		throw transportFailed("unexpected_tool_calls");
	}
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
): ModelAnswer<Value> {
	const { text, model } = reply;
	return {
		output,
		text,
		model,
		usage,
		turns,
		messages: [{ role: "assistant", content: text }],
	};
}

/** The answer of a text call, or the error its end stands for. */
function textAnswerOf(reply: ModelReply): ModelAnswer<string> {
	ensureAnswer(reply);
	return answerOf(reply, reply.text, sumOf(undefined, reply.usage), 1);
}

/**
 * A `ModelService` over `backend`, which only makes one request: what a call
 * may ask, its aliases and its errors are here. An adapter for a provider is
 * a backend. Tools are not built yet, and are refused.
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

	/** The request of a call, once everything it asks but `output` was accepted. */
	function requestOf(
		options: Omit<StreamOptions, "output">,
	): ModelRequest<Entry> {
		const entry = entries.get(options.model);
		if (entry === undefined) {
			throw new UnknownModel({
				source: SOURCE,
				details: { alias: String(options.model).slice(0, 64) },
			});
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
		if (options.tools !== undefined && options.tools.length > 0) {
			throw invalid("`tools` are not supported yet.");
		}
		const { system, messages, signal } = options;
		return {
			entry,
			...(system === undefined ? {} : { system }),
			messages,
			tools: [],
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
				if (part && "reply" in part) return checked(part.reply);
				if (typeof part?.text !== "string") {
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
		async generate<Output extends AnyBlueprint | undefined>(
			options: GenerateOptions<Output, Alias>,
		): Promise<ModelAnswer<ModelOutput<Output>>> {
			let request = requestOf(options);
			const { output, limits } = options;
			const shape = output === undefined ? undefined : outputShapeOf(output);
			if (output !== undefined) {
				if (shape === undefined) {
					throw invalid("Expected `output` to be a blueprint.");
				}
				backend.check?.(shape.schema, request.entry);
				request = { ...request, schema: shape.schema };
			}
			const retries = limits?.retries ?? RETRIES;
			let usage: ModelUsage | undefined;
			for (let turns = 1; ; turns++) {
				const reply = checked(
					await guarded(request.signal, () => backend.request(request)),
				);
				usage = sumOf(usage, reply.usage);
				ensureAnswer(reply);
				const read = shape ? shape.read(reply.text) : { value: reply.text };
				if ("value" in read) {
					const value = read.value as ModelOutput<Output>;
					return answerOf(reply, value, usage, turns);
				}
				if (turns > retries) {
					throw new ModelOutputInvalid({
						source: SOURCE,
						details: { issues: read.kept },
					});
				}
				request = {
					...request,
					messages: [
						...request.messages,
						...correctionOf(reply.text, read.told),
					],
				};
			}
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
			const answer = (async () => {
				try {
					const request = requestOf(options);
					if ((options as { readonly output?: unknown }).output !== undefined) {
						throw invalid("`stream` takes no `output`.");
					}
					const signal = request.signal
						? AbortSignal.any([request.signal, left.signal])
						: left.signal;
					const reply = await streamed({ ...request, signal }, (text) => {
						received.push({ type: "text", text });
						wake();
					});
					return textAnswerOf(reply);
				} finally {
					done = true;
					wake();
				}
			})();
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
