import type { ExceptionLayers } from "./enums/exception-layers";
import type {
	ExceptionArgs,
	ExceptionClass,
	ExceptionDeclaration,
	ExceptionFrame,
	ExceptionInit,
	ExceptionPropagation,
	ExceptionScope,
} from "./types/exception.interface";

/** Name given to an error that is not an `Exception` when it gets wrapped. */
export const UNEXPECTED_ERROR = "UnexpectedError";

/** What stands for the message of an error that holds a query and its parameters. */
export const QUERY_ERROR_MESSAGE =
	"A database query failed; its SQL and parameters are not kept.";

/** Whether `error` itself holds a query with its bound parameters. */
function holdsQuery(error: Error): boolean {
	const fields = error as Error & { query?: unknown; params?: unknown };
	return (
		(typeof fields.query === "string" && Array.isArray(fields.params)) ||
		error.message.includes("Failed query:")
	);
}

/**
 * Whether `error` or one of its causes (8 at most, each once) holds a query
 * with its bound parameters.
 */
function chainHoldsQuery(error: Error): boolean {
	const seen = new Set<unknown>();
	for (
		let current: unknown = error, depth = 0;
		current instanceof Error && depth < 8 && !seen.has(current);
		current = current.cause, depth++
	) {
		seen.add(current);
		if (holdsQuery(current)) return true;
	}
	return false;
}

/**
 * The message of `error`, unless it or one of its causes holds a query with
 * its bound parameters (as the `DrizzleQueryError` of drizzle-orm does:
 * `query`, `params` and a message made of both), which can carry any value
 * of a row, sensitive ones included: such a message is never copied into an
 * exception, a log or a problem.
 */
export function errorMessageOf(error: unknown): string {
	if (!(error instanceof Error)) return String(error);
	return chainHoldsQuery(error) ? QUERY_ERROR_MESSAGE : error.message;
}

/**
 * What stands for an error holding a query and its parameters as a cause:
 * its name and `code`, with `QUERY_ERROR_MESSAGE` and no stack beyond its
 * first line, so printing the cause (`console.error`, `util.inspect`, a
 * logger's error serializer) shows neither.
 */
function queryErrorCopyOf(error: Error): Error {
	const copy = new Error(QUERY_ERROR_MESSAGE);
	copy.name = error.name;
	const { code } = error as Error & { code?: unknown };
	if (typeof code === "string" || typeof code === "number")
		Object.defineProperty(copy, "code", { value: code, enumerable: true });
	copy.stack = `${copy.name}: ${QUERY_ERROR_MESSAGE}`;
	return copy;
}

/**
 * The frames another process sent with an error, as the `cause` of the
 * exception that raised it here: the trace text of a debug problem
 * (`Exception.toString()`) read back by `remoteServiceOf`. It is not an
 * exception, so the chain of the exception (its `origin`, `find`, `is`,
 * `passedThrough`, and what sinks read for the status) ends where it was
 * raised here; `trace` and `toString()` show its frames before it, in order,
 * each marked `remote: true` (and `(remote)` in `toString()`).
 * @internal
 */
export class RemoteTrace extends Error {
	override readonly name = "RemoteTrace";
	/** The frames, the first the outermost one, as `toString()` lists them. */
	readonly frames: readonly ExceptionFrame[];

	constructor(frames: readonly Omit<ExceptionFrame, "remote">[]) {
		super(`The trace another process sent (${frames.length} frames).`);
		this.frames = Object.freeze(
			frames.map((frame) => Object.freeze({ ...frame, remote: true as const })),
		);
	}
}

/**
 * An error that knows the layer it was raised in and who raised it. Passing it
 * to an upper layer (`propagate`, or a new exception with it as `cause`) keeps
 * every step in `trace`.
 */
export class Exception<Details = unknown> extends Error {
	override readonly name: string;
	readonly layer: ExceptionLayers;
	readonly source: string;
	readonly details: Details;
	override readonly cause?: unknown;

	constructor({
		layer,
		name,
		source,
		message,
		details,
		cause,
	}: ExceptionInit<Details>) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = name;
		this.layer = layer;
		this.source = source;
		this.details = details as Details;
		this.cause = cause;
	}

	/** `error` as an exception; anything else is wrapped as raised in `scope`. */
	static from(error: unknown, scope: ExceptionScope): Exception {
		if (error instanceof Exception) return error;

		const message = errorMessageOf(error);
		return new Exception({
			...scope,
			name: UNEXPECTED_ERROR,
			message,
			cause:
				error instanceof Error && chainHoldsQuery(error)
					? queryErrorCopyOf(error)
					: error,
		});
	}

	/** This step of the trace. */
	get frame(): ExceptionFrame<Details> {
		const { layer, name, source, message, details } = this;
		return { layer, name, source, message, details };
	}

	/**
	 * Every step, from where it was first raised to this one; the frames
	 * another process sent with it (see `remoteServiceOf`) come first.
	 */
	get trace(): readonly ExceptionFrame[] {
		const chain = this.chain();
		const frames = chain.map((exception) => exception.frame);
		return [...frames, ...remoteFramesOf(chain)].reverse();
	}

	/** The exception that was first raised. */
	get origin(): Exception {
		return this.chain().at(-1) as Exception;
	}

	/** The first exception of the trace, from this one down, that is `target`. */
	find<Instance extends Exception>(
		target: ExceptionClass<Instance> | string,
	): Instance | undefined {
		return this.chain().find((exception) =>
			typeof target === "string"
				? exception.name === target
				: exception instanceof target,
		) as Instance | undefined;
	}

	/** Whether `target` is this exception or one of its causes. */
	is(target: ExceptionClass | string): boolean {
		return this.find(target) !== undefined;
	}

	/** Whether the exception was raised or passed through `layer`. */
	passedThrough(layer: ExceptionLayers): boolean {
		return this.chain().some((exception) => exception.layer === layer);
	}

	/**
	 * Passes the exception to an upper layer: a new exception in `scope`, with
	 * this one as its cause, keeping its name and message unless given others.
	 * With the same name and no new `details`, an exception of a class declared
	 * with `exceptionOf` (or of a subclass of one) stays an instance of that
	 * class and keeps its `details`, so `instanceof` holds across layers; the
	 * constructor of the class does not run again.
	 */
	propagate(
		scope: ExceptionScope & {
			readonly name?: undefined;
			readonly message?: string;
			readonly details?: undefined;
		},
	): Exception<Details>;
	propagate<Next = undefined>(
		scope: ExceptionPropagation<Next>,
	): Exception<Next>;
	propagate({
		layer,
		source,
		name = this.name,
		message = this.message,
		details,
	}: ExceptionPropagation): Exception {
		const keepsClass =
			name === this.name && details === undefined && isDeclaredInstance(this);
		const init: ExceptionInit = {
			layer,
			source,
			name,
			message,
			details: keepsClass ? this.details : details,
			cause: this,
		};

		// Only the constructor of `Exception` runs, with the prototype of the class.
		return keepsClass
			? Reflect.construct(Exception, [init], this.constructor)
			: new Exception(init);
	}

	toJSON(): ExceptionFrame<Details> & { trace: readonly ExceptionFrame[] } {
		return { ...this.frame, trace: this.trace };
	}

	override toString(): string {
		const chain = this.chain();
		return [...chain, ...remoteFramesOf(chain)]
			.map(
				(frame, index) =>
					`${index === 0 ? "" : "  <- "}${"remote" in frame && frame.remote === true ? "(remote) " : ""}${frame.name} [${frame.layer} @ ${frame.source}]: ${frame.message}`,
			)
			.join("\n");
	}

	/** This exception followed by its causes that are exceptions. */
	private chain(): Exception[] {
		const chain: Exception[] = [];
		for (
			let current: unknown = this;
			current instanceof Exception;
			current = current.cause
		) {
			chain.push(current);
		}
		return chain;
	}
}

/** The frames of the `RemoteTrace` that `chain` ends on, the outermost first. */
function remoteFramesOf(
	chain: readonly Exception[],
): readonly ExceptionFrame[] {
	const last = chain.at(-1)?.cause;
	return last instanceof RemoteTrace ? last.frames : [];
}

/** A class declared with `exceptionOf`. */
export interface DeclaredExceptionClass<Details = undefined> {
	new (args: ExceptionArgs<Details>): Exception<Details>;
	readonly prototype: Exception<Details>;
	readonly layer: ExceptionLayers;
	from: typeof Exception.from;
}

const declarations = new WeakMap<object, { readonly message: unknown }>();

/** Whether the class of `exception` is, or extends, one made by `exceptionOf`. */
function isDeclaredInstance(exception: Exception): boolean {
	for (
		let current: unknown = exception.constructor;
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		if (declarations.has(current)) return true;
	}
	return false;
}

/** Whether `value` is a class made by `exceptionOf`. */
export function isDeclaredException(
	value: unknown,
): value is DeclaredExceptionClass<never> {
	return typeof value === "function" && declarations.has(value);
}

/** The message `exceptionOf` got, when it was a string; `undefined` otherwise. */
export function declaredMessageOf(
	Declared: DeclaredExceptionClass<never>,
): string | undefined {
	const { message } = declarations.get(Declared) ?? {};
	return typeof message === "string" ? message : undefined;
}

/**
 * Declares an exception of `layer`, e.g.
 * `throw new PropertyRequired({ source: "email" })`. Its `details` are typed
 * by the parameter of `message`, when it is a function.
 *
 * @example
 * ```ts
 * import { ExceptionLayers, exceptionOf } from "@afora/core";
 *
 * const UserNotFound = exceptionOf({
 * 	layer: ExceptionLayers.UseCase,
 * 	name: "UserNotFound",
 * 	message: ({ id }: { id: string }) => `There is no user ${id}.`,
 * });
 *
 * const error = new UserNotFound({ source: "FindUser", details: { id: "42" } });
 * error.message; // "There is no user 42."
 * error.layer; // ExceptionLayers.UseCase
 * ```
 */
export function exceptionOf<Details = undefined>({
	layer,
	name,
	message,
}: ExceptionDeclaration<Details>): DeclaredExceptionClass<Details> {
	class DeclaredException extends Exception<Details> {
		static readonly layer = layer;

		constructor({
			source,
			details,
			cause,
			message: custom,
		}: ExceptionArgs<Details>) {
			super({
				layer,
				name,
				source,
				details,
				cause,
				message:
					custom ??
					(typeof message === "function"
						? message(details as Details, source)
						: message),
			});
		}
	}

	Object.defineProperty(DeclaredException, "name", { value: name });
	declarations.set(DeclaredException, { message });

	return DeclaredException;
}
