import type { AnyBlueprint } from "../../blueprint/types/blueprint.interface";
import type { AnyCommand } from "../../command/types/command.interface";
import type { StoredEvents } from "../../delivery/replay";
import type { IEventPublisher } from "../../event-policy/types/event-policy.interface";
import type { JsonValue } from "../../json";
import type { UseCasePresentation } from "../../presentation/types/presentation.interface";
import type { Kind } from "../../symbols/kind";
import type { AnyUseCaseResponse } from "../../use-case/response";
import type {
	AccessDeclaration,
	Principal,
} from "../../use-case/types/access.interface";
import type { UseCaseLimit } from "../../use-case/types/limits.interface";
import type { LiveDeclaration } from "../../use-case/types/live.interface";
import type { OnPart } from "../../use-case/types/parts.interface";
import type { RouteDeclaration } from "../../use-case/types/route.interface";
import type { AnyExceptionClass } from "../../use-case/use-case";
import type { StageStream } from "./stream.interface";

/** The options of a stage: a JSON object. */
export type StageOptions = { readonly [key: string]: JsonValue };

/** An HTTP-style status by exception name. */
export type OutputStatuses = Readonly<Record<string, number>>;

/**
 * The call of an operation: `context` is what the command (or use case)
 * declares, and `principal` is who calls, as the sink authenticated it
 * (`null` or absent for an anonymous caller). An operation with an `access`
 * checks the principal before it runs. `native` is the native request of the
 * sink (e.g. the Hono context), given to the factories of services.
 * `idempotencyKey` is the key the caller sent, which only an `idempotent`
 * operation reads. `onPart` takes the parts of an operation with `parts`, and
 * `signal` asks the call to stop (see `command.run`).
 */
export interface OperationCallOptions {
	readonly context?: unknown;
	readonly principal?: Principal | null;
	readonly native?: unknown;
	readonly idempotencyKey?: string;
	/** Takes each part, checked and not masked, of an operation that answers in parts. @experimental */
	readonly onPart?: OnPart;
	/** Read as `this.signal`; aborted while parts are yielded, the call rejects with `CallAborted`. It asks, and does not undo. @experimental */
	readonly signal?: AbortSignal;
	/** Told of a generator of parts that an abort left running; `closing` resolves once it closed. @experimental */
	readonly onAbandoned?: (closing: Promise<void>) => void;
}

/**
 * One operation of a command, as an output sees it. Frozen; transforms change
 * a copy with `operationOf`.
 */
export interface OperationDescriptor {
	readonly kind: "operation";
	readonly version: 1;
	/** `"Users.register"`. */
	readonly id: string;
	/** The name of the command. */
	readonly command: string;
	/** The operation name inside the command. */
	readonly name: string;
	/** The `useCaseName`. */
	readonly useCase: string;
	/** The use case description, else the command one. */
	readonly description?: string;
	/** The command tags, then the use case ones, deduplicated. */
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	readonly input: AnyBlueprint;
	/** An object blueprint, or a list made by `listOf`. */
	readonly response: AnyUseCaseResponse;
	/** The command context, else the use case one. */
	readonly context?: AnyBlueprint;
	/** The `errors` of the use case, and `UseCaseLimitReached` when it has `limits`. */
	readonly errors: readonly AnyExceptionClass[];
	/** The route the use case declares (`route` or `@Route`), if any. */
	readonly route?: RouteDeclaration;
	/** Who may call it, as the use case declares (`access` or `@Access`), if it does. */
	readonly access?: AccessDeclaration;
	/** How many times it may be called, as the use case declares (`limits`), if it does. */
	readonly limits?: readonly UseCaseLimit[];
	/** The topics that change its answer, as the use case declares (`live`) or, for a standard query, as the application publishes. */
	readonly live?: LiveDeclaration;
	/** How its input is shown, as the use case declares (`presentation`), if it does. @experimental */
	readonly presentation?: UseCasePresentation;
	/** Present when a call repeated with the same `idempotencyKey` is answered once. */
	readonly idempotent?: true;
	/** What each part of its answer must be, when the use case declares `parts`. @experimental */
	readonly parts?: AnyBlueprint;
	/** Present when its optional input `version` is the one the stored entity must have: `If-Match` over HTTP. */
	readonly versioned?: true;
	/** Present when a sink that serves HTTP may route it only as a `post`, with its input in the body. */
	readonly postOnly?: true;
	/** Set by transforms; `{}` initially. */
	readonly meta: Readonly<Record<string, unknown>>;
	/**
	 * `command.run(name, input, { context })`, after the check of `access`:
	 * it rejects with `Unauthenticated` or `Forbidden` before anything runs,
	 * and with `UseCaseLimitReached` when a call is past one of its `limits`.
	 * When the use case chose a status with `withStatus`, the body it
	 * resolves with carries it: a sink that serves HTTP reads it with
	 * `chosenStatusOf`, the others ignore it.
	 */
	invoke(input: unknown, options?: OperationCallOptions): Promise<unknown>;
}

/** What `operationOf` can change. */
export interface OperationPatch {
	readonly meta?: Readonly<Record<string, unknown>>;
	readonly tags?: readonly string[];
	readonly description?: string | undefined;
	readonly deprecated?: boolean;
	readonly invoke?: OperationDescriptor["invoke"];
}

/** What a stage knows about the output running it. */
export interface StageContext {
	readonly output: {
		readonly name: string;
		readonly statuses: OutputStatuses;
	};
	/**
	 * The repositories of the application that serves the output, by the
	 * name it registers them under, for a sink option that names one (the
	 * `auth.check` of the HTTP sinks); absent for an output built outside
	 * an application.
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/**
	 * The publishers of that application, by key, and what its outbox gave
	 * them, when it has a `delivery`: for a stage with a `stream`. Experimental.
	 */
	readonly publishers?: Readonly<Record<string, IEventPublisher>>;
	readonly storedEvents?: StoredEvents;
	/**
	 * The streams of the stages before the sink, which a sink that serves HTTP
	 * takes with `compileRoutes`. Reading it says that the sink serves them:
	 * an output with a stream that its sink does not read is refused.
	 * Experimental.
	 */
	readonly streams?: readonly StageStream[];
}

/** A stage that changes (or removes, with `null`) each operation. */
export interface TransformStage<Options extends object = StageOptions> {
	readonly kind: "transform";
	readonly name?: string;
	readonly options?: Options;
	apply(
		operation: OperationDescriptor,
		context: StageContext,
	): OperationDescriptor | null;
	/** A route of its own, a stream, for the sink that serves the output over HTTP. Experimental. */
	stream?(context: StageContext): StageStream;
}

/** The last stage: builds something concrete out of the operations. */
export interface SinkStage<
	Result = unknown,
	Options extends object = StageOptions,
> {
	readonly kind: "sink";
	readonly name?: string;
	readonly options?: Options;
	build(
		operations: readonly OperationDescriptor[],
		context: StageContext,
	): Result;
}

/** Any stage. */
// biome-ignore lint/suspicious/noExplicitAny: stages of any options and result
export type Stage = TransformStage<any> | SinkStage<any, any>;

// biome-ignore lint/suspicious/noExplicitAny: transforms of any options
type AnyTransform = TransformStage<any>;
// biome-ignore lint/suspicious/noExplicitAny: sinks of any options
type AnySink<Result> = SinkStage<Result, any>;

/**
 * What a stage is, out of band: a name and JSON options, or opaque. `hooks`
 * is `true` on a stage given hooks (code, which the description leaves out).
 */
export type StageDescription =
	| {
			readonly kind: "transform" | "sink";
			readonly name: string;
			readonly options: StageOptions;
			readonly hooks?: true;
	  }
	| { readonly kind: "opaque" };

/**
 * What `transformOf` takes: the `name` of the stage, the `apply` function that
 * changes each operation (or removes it) and an optional `validate` of its
 * options.
 */
export interface TransformSettings<Options extends object, Hooks = never> {
	readonly name: string;
	/** Returns the operation, a changed copy, or `null` to remove it. */
	readonly apply: (
		operation: OperationDescriptor,
		options: Options,
		context: StageContext,
	) => OperationDescriptor | null;
	/** Why `options` cannot be used, or `undefined`. Checked when the stage is made. */
	readonly validate?: (options: Options) => string | undefined;
	/**
	 * A route the stage adds to the sink that serves the output over HTTP: a
	 * stream. Made when the output is built, in the application that serves
	 * it. `hooks` is the second argument the stage was made with.
	 * Experimental.
	 */
	readonly stream?: (
		options: Options,
		context: StageContext,
		hooks: Hooks | undefined,
	) => StageStream;
}

/**
 * What `sinkOf` takes: the `name` of the stage, the `build` function that turns
 * the operations into the result of the output (a server, a document...) and an
 * optional `validate` of its options.
 */
export interface SinkSettings<Result, Options extends object, Hooks = never> {
	readonly name: string;
	/**
	 * `hooks` is the second argument the stage was made with: what cannot be
	 * JSON (functions, an instance of a server). It is not part of the
	 * description of the stage.
	 */
	readonly build: (
		operations: readonly OperationDescriptor[],
		options: Options,
		context: StageContext,
		hooks: Hooks | undefined,
	) => Result;
	/** Why `options` cannot be used, or `undefined`. Checked when the stage is made. */
	readonly validate?: (options: Options) => string | undefined;
}

/** Makes a stage from JSON `options` and, for a stage with a `stream`, `hooks` (see `SinkFactory`). */
export type TransformFactory<
	Options extends object = StageOptions,
	Hooks = never,
> = (options?: Options, hooks?: Hooks) => TransformStage<Options>;
/**
 * Makes a sink stage from JSON `options` and, second, `hooks`: what cannot be
 * JSON (functions, an instance of a server), which the description of the stage
 * leaves out. What `sinkOf` returns.
 */
export type SinkFactory<
	Result = unknown,
	Options extends object = StageOptions,
	Hooks = never,
> = (options?: Options, hooks?: Hooks) => SinkStage<Result, Options>;
/** Any stage factory. */
// biome-ignore lint/suspicious/noExplicitAny: factories of any options and result
export type StageFactory = TransformFactory<any> | SinkFactory<any, any>;

/** Stage factories by name. */
export interface IStageCatalog<
	Factories extends Readonly<Record<string, StageFactory>> = Readonly<
		Record<string, StageFactory>
	>,
> {
	readonly [Kind]: "stage-catalog";
	readonly stages: Factories;
	readonly list: readonly StageFactory[];
	/** Makes the stage `name` with `options`; throws `InvalidOutputStage` for an unknown name. */
	resolve(name: string, options?: StageOptions): Stage;
}

/** The result of the sink at the end of a pipe, or `never` when there is none. */
export type PipeResult<Pipe extends readonly Stage[]> = Pipe extends readonly [
	...Stage[],
	// biome-ignore lint/suspicious/noExplicitAny: any options
	SinkStage<infer Result, any>,
]
	? Result
	: never;

/** An application, as far as an output is concerned: it gives its commands. */
export interface OutputApplication {
	readonly [Kind]: "application";
	readonly commands: Readonly<Record<string, AnyCommand>>;
}

/** What an output takes its commands from. */
export type OutputSource = AnyCommand | OutputApplication;

/**
 * What `outputOf` takes: the `name` of the output, the `commands` it exposes
 * (commands, applications or a mix), the `statuses` by exception name and the
 * `pipe` of stages that transform its operations and end in a sink.
 */
export interface OutputSettings<Pipe extends readonly Stage[]> {
	readonly name: string;
	/** The commands the output exposes: commands, applications (all their commands) or a mix. */
	readonly commands: OutputApplication | readonly OutputSource[];
	/** HTTP-style status by exception name. */
	readonly statuses?: OutputStatuses;
	/**
	 * With `required: true`, an operation with no `access` makes the
	 * declaration throw `InvalidOutputStage`; `{ public: true }` says anyone.
	 */
	readonly access?: { readonly required?: boolean };
	readonly pipe?: Pipe;
}

/** An output made by `outputOf`. */
export interface OutputOf<Result = never> {
	readonly [Kind]: "output";
	readonly outputName: string;
	readonly commands: readonly AnyCommand[];
	/** The operations after the transforms, in declaration order. */
	readonly operations: readonly OperationDescriptor[];
	readonly stages: readonly Stage[];
	readonly statuses: OutputStatuses;
	/** Present, with `required: true`, when every operation must declare an `access`. */
	readonly access?: { readonly required: true };
	/** The result of the sink (memoized); throws when the pipe has no sink. */
	build(): Result;
	/** The result of the sink when the last stage is one, else a new, unnamed output. */
	pipe<Built>(...stages: [...AnyTransform[], AnySink<Built>]): Built;
	pipe(...stages: Stage[]): OutputOf<never>;
}

/** Any output. */
// biome-ignore lint/suspicious/noExplicitAny: outputs of any result
export type AnyOutput = OutputOf<any>;

/** An RFC 9457 problem. */
export interface Problem {
	readonly type: string;
	readonly title: string;
	readonly status: number;
	readonly detail: string;
	readonly layer?: string;
	/** Only for a 400 with validation issues. */
	readonly issues?: readonly {
		readonly path: readonly (string | number)[];
		readonly code: string;
		readonly message: string;
	}[];
	/**
	 * The entity as stored now, masked: only when a standard use case met
	 * another `version` than the one the call expects.
	 */
	readonly current?: unknown;
	/** Only for a limit that was reached: which one, as `"too_many_attempts"`. */
	readonly code?: string;
	/** Only for a limit that was reached: the seconds to wait, as the header `Retry-After`. */
	readonly retryAfter?: number;
	/** Only with `debug`. */
	readonly trace?: string;
}

/**
 * What `problemOf` takes: the HTTP `status` of the problem, `debug`, which
 * adds the `trace` and the real `detail` of a 5xx, and what the output
 * declares (`statuses`, the `operation` and its `errors`): the `detail` of a
 * declared exception is kept at any status. `current: false` leaves the
 * entity of a version conflict out, for a caller its success gives none.
 */
export interface ProblemOptions {
	readonly status: number;
	readonly debug?: boolean;
	readonly statuses?: OutputStatuses;
	readonly operation?: Pick<OperationDescriptor, "errors">;
	readonly current?: boolean;
}
