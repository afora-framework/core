import type { AnyBlueprint, EntityDuration, ServiceScope } from "@afora/core";

/** One message of a conversation with a model. */
export type ModelMessage =
	| { readonly role: "user"; readonly content: string }
	| {
			readonly role: "assistant";
			readonly content: string;
			readonly toolCalls?: readonly ModelToolCall[];
	  }
	| {
			readonly role: "tool";
			readonly toolCallId: string;
			readonly content: string;
			readonly isError?: true;
	  };

/** A tool the model asked for. */
export interface ModelToolCall {
	readonly id: string;
	readonly name: string;
	readonly input: unknown;
}

/** A tool a model can call. */
export interface ModelTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
	/** The id of the operation it runs, for one `modelTools` made. */
	readonly operation?: string;
	run(
		input: unknown,
		call: { readonly signal?: AbortSignal },
	): Promise<ModelToolResult>;
}

/** What a tool gives back to the model. */
export interface ModelToolResult {
	readonly content: string;
	readonly isError?: true;
}

/** The tokens spent. `cost` is there only when the provider gives it. */
export interface ModelUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cost?: number;
}

/** The limits of one call. */
export interface ModelLimits {
	/** Output tokens of one request. 1024 by default. */
	readonly maxTokens?: number;
	/** Retries of an invalid output, 0 to 5. 1 by default. */
	readonly retries?: number;
	/**
	 * Requests of a tool loop, retries included, 1 to 50. 5 by default.
	 * Without tools there is no loop, and only `retries` bounds the requests.
	 */
	readonly turns?: number;
}

/** What `generate` takes. */
export interface GenerateOptions<
	Output extends AnyBlueprint | undefined = undefined,
	Alias extends string = string,
> {
	/** An alias the application declared, not the id of the provider. */
	readonly model: Alias;
	readonly messages: readonly ModelMessage[];
	readonly system?: string;
	readonly tools?: readonly ModelTool[];
	/** The shape the answer must pass. */
	readonly output?: Output;
	readonly limits?: ModelLimits;
	readonly signal?: AbortSignal;
}

/** What `stream` takes: as `generate`, without `output`. */
export type StreamOptions<Alias extends string = string> = Omit<
	GenerateOptions<undefined, Alias>,
	"output"
> & { readonly output?: never };

/** What `output` of an answer is: the value of the blueprint, else the text. */
export type ModelOutput<Output> = Output extends {
	parse(value: unknown): infer Value;
}
	? Value
	: string;

/** What a call gives. */
export interface ModelAnswer<Value = string> {
	/** The text, or the value of the `output` blueprint. */
	readonly output: Value;
	readonly text: string;
	/** The id of the model that answered. */
	readonly model: string;
	/** The sum of all requests of the call. */
	readonly usage: ModelUsage;
	/** The requests made. */
	readonly turns: number;
	/** The messages the call added. */
	readonly messages: readonly ModelMessage[];
}

/**
 * A part of a stream, as it arrives: text of the answer, or the name of a tool
 * that starts, never its arguments nor its result.
 */
export type ModelStreamPart =
	| { readonly type: "text"; readonly text: string }
	| { readonly type: "tool"; readonly name: string };

/**
 * The answer as it arrives. Iterating throws what `answer` rejects with, and
 * a caller that only iterates leaves no unhandled rejection. Leaving an
 * iteration early (`break`, `return`, `throw`) aborts the request, and
 * `answer` rejects with `ModelAborted`; a caller that only awaits `answer`
 * gets all of it.
 */
export interface ModelStream extends AsyncIterable<ModelStreamPart> {
	readonly answer: Promise<ModelAnswer<string>>;
}

/** A language model, called by the aliases the application declared. */
export interface ModelService<Alias extends string = string> {
	readonly provider: string;
	/** The aliases declared. */
	readonly models: readonly Alias[];
	generate<Output extends AnyBlueprint | undefined = undefined>(
		options: GenerateOptions<Output, Alias>,
	): Promise<ModelAnswer<ModelOutput<Output>>>;
	stream(options: StreamOptions<Alias>): ModelStream;
}

/** One request to a provider. */
export interface ModelRequest<Entry> {
	/** What the alias stands for, as the adapter declared it. */
	readonly entry: Entry;
	readonly system?: string;
	readonly messages: readonly ModelMessage[];
	readonly tools: readonly ModelTool[];
	/** The JSON Schema of the output. */
	readonly schema?: object;
	readonly maxTokens: number;
	readonly signal?: AbortSignal;
}

/** What a provider answered to one request. */
export interface ModelReply {
	readonly text: string;
	readonly toolCalls: readonly ModelToolCall[];
	/** The id of the model that answered. */
	readonly model: string;
	readonly usage: ModelUsage;
	/** Why it ended; `schema` when the provider could not hold the answer to the schema. */
	readonly end: "stop" | "tools" | "length" | "refusal" | "schema";
}

/** What an adapter is: one request, and its stream. */
export interface ModelBackend<Entry> {
	request(request: ModelRequest<Entry>): Promise<ModelReply>;
	/** The parts of text, then the reply as the last item. */
	stream(
		request: ModelRequest<Entry>,
	): AsyncIterable<{ readonly text: string } | { readonly reply: ModelReply }>;
	/** Throws `InvalidModelSchema` for a schema the provider cannot take, before any call. */
	check?(schema: object, entry: Entry): void;
}

/** Why an answer is not valid: where and why, never the value. */
export interface ModelIssue {
	readonly path: readonly (string | number)[];
	readonly code: string;
	readonly message: string;
}

/** What a limit per caller counts by: their subject, or a key of the context. */
export type ModelLimitPer = "subject" | `context.${string}`;

/** A limit per caller in a window of time, which starts at its first request. */
export interface ModelCallerLimit {
	/** Requests, or tokens of input and output, in one window. */
	readonly max: number;
	/**
	 * What each count is for. A list is one count for the values together:
	 * `["subject", "context.team"]` is per caller and team.
	 */
	readonly per: ModelLimitPer | readonly ModelLimitPer[];
	/** How long the window lasts, 1 second to 366 days: `{ days: 1 }`. */
	readonly window: EntityDuration;
}

/** The limits of each caller of a model, over all their calls. */
export interface ModelCallerLimits {
	/** Requests to the provider, retries and turns of tools included. */
	readonly calls?: ModelCallerLimit;
	/** Tokens of input and output. */
	readonly tokens?: ModelCallerLimit;
}

/** Who calls and what traces, as the scope of a service says them. */
export type ModelCaller = Pick<
	ServiceScope,
	"principal" | "context" | "startSpan"
>;

/** Where the counts of the limits per caller live. The keys are digests. */
export interface ModelBudget {
	/**
	 * Takes `amount` of `key`, unless that would pass `max` in its window of
	 * `windowMs`: then `ok` is false and nothing is taken. In one atomic
	 * operation. `resetsAt` is when the window ends, in epoch milliseconds.
	 */
	reserve(
		key: string,
		amount: number,
		windowMs: number,
		max: number,
	): Promise<{ readonly ok: boolean; readonly resetsAt: number }>;
	/**
	 * Adds `delta`, which may be negative, to `key`, in the window that ends at
	 * `resetsAt`, never below 0. Nothing when that window ended.
	 */
	settle(key: string, resetsAt: number, delta: number): Promise<void>;
}
