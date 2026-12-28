import { isBlueprint } from "../blueprint/is-blueprint";
import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";
import { Kind } from "../symbols/kind";
import { CallAborted } from "./call-aborted";
import { parseResponse } from "./response";
import type { OnPart, PartsCall } from "./types/parts.interface";
import type { RouteDeclaration } from "./types/route.interface";

/** Why a use case with `parts` cannot be served on `route`, if it cannot. @internal */
export function partsRouteIssue(
	parts: AnyBlueprint | undefined,
	route: RouteDeclaration | undefined,
): string | undefined {
	return parts !== undefined && Object.keys(route?.setCookie ?? {}).length > 0
		? "parts sends the status and the headers before the response is known, and route.setCookie sets a cookie from it: a use case that answers in parts cannot set cookies."
		: undefined;
}

/** What a use case with `parts` is made of. */
interface PartsUseCase {
	readonly steps: unknown;
	readonly idempotent: boolean;
	readonly live: unknown;
	readonly route: RouteDeclaration | undefined;
}

/** The `parts` of a use case, or the reason it is not valid. @internal */
export function partsDeclarationOf(
	parts: unknown,
	useCase: PartsUseCase,
): AnyBlueprint | string | undefined {
	if (parts === undefined) return undefined;
	if (!isBlueprint(parts) || parts.optional) {
		return "Expected parts to be a non-optional object blueprint; a list is not one.";
	}
	if (useCase.steps !== undefined) {
		return "parts is for a hand-written execute that yields them: steps yield nothing.";
	}
	if (useCase.idempotent) {
		return "parts cannot be idempotent: a repeated call gets the stored answer, without the parts.";
	}
	if (useCase.live !== undefined) {
		return "parts cannot be live: a client that follows a use case is sent its answer, not parts.";
	}
	return partsRouteIssue(parts, useCase.route) ?? parts;
}

const tagOf = (value: unknown): string => Object.prototype.toString.call(value);

/**
 * Why `execute` cannot be written as it is, with or without `parts`, or
 * `undefined`. @internal
 */
export function generatorIssue(
	execute: unknown,
	parts: AnyBlueprint | undefined,
): string | undefined {
	const tag = tagOf(execute);
	if (tag === "[object GeneratorFunction]") {
		return "execute is a sync generator: the parts of an answer are yielded by async *execute(), of a use case that declares parts.";
	}
	return tag === "[object AsyncGeneratorFunction]" && parts === undefined
		? "execute is a generator, which answers in parts: declare what each part is with the parts setting."
		: undefined;
}

const invalidResponse = (source: string, reason: string): never => {
	throw new Exception({
		layer: ExceptionLayers.UseCase,
		name: "InvalidUseCaseResponse",
		source,
		message: `Invalid UseCase response: ${reason}.`,
		details: { issues: [] },
	});
};

/**
 * Throws when a use case without `parts` answered with a generator, which its
 * declaration could not tell: a function returned it. @internal
 */
export function refuseGenerator(returned: unknown, source: string): void {
	const tag = tagOf(returned);
	if (tag === "[object AsyncGenerator]" || tag === "[object Generator]") {
		invalidResponse(
			source,
			"a generator, from a use case that declares no parts",
		);
	}
}

/** The `CallAborted` of a call of `source` whose `signal` was aborted. @internal */
export const callAborted = (source: string, signal: AbortSignal) =>
	new CallAborted({ source, cause: signal.reason });

/** What the iteration of the parts of one execution reads of it. */
export interface PartsHost extends PartsCall {
	readonly source: string;
	/** Takes the events of the entities a part holds. */
	collect(part: unknown): void;
	/** Throws what a part that does not fit `parts` is. */
	invalid(issues: readonly Issue[]): never;
	/** Told of a generator that is left running, and closes once it settles. */
	abandon(closing: Promise<void>): void;
}

const ignore = (): void => {};

/**
 * Waits for work unless `signal` is aborted, then rejecting at once with
 * `CallAborted` whatever the work does later. One listener, until `end`.
 */
function interruptedBy(signal: AbortSignal | undefined, source: string) {
	if (signal === undefined) {
		return {
			check: ignore,
			wait: <Value>(work: Promise<Value>): Promise<Value> => work,
			end: ignore,
		};
	}
	let stop: (() => void) | undefined;
	const listener = () => stop?.();
	signal.addEventListener("abort", listener);
	const check = () => {
		if (signal.aborted) throw callAborted(source, signal);
	};
	return {
		check,
		wait: <Value>(work: Promise<Value>): Promise<Value> =>
			new Promise<Value>((resolve, reject) => {
				stop = () => reject(callAborted(source, signal));
				// What the work does after an abort is of the abort.
				const settle = (done: () => void) => () =>
					signal.aborted ? stop?.() : done();
				work.then(
					(value) => settle(() => resolve(value))(),
					(error) => settle(() => reject(error))(),
				);
				if (signal.aborted) stop();
			}),
		end: () => signal.removeEventListener("abort", listener),
	};
}

/**
 * What `execute` of a use case with `parts` answers: what it returned, once
 * every part it yields, if it is a generator, passed `parts` and was taken.
 * Each part is asked for after the one before it was taken; a part that is
 * invalid or not taken closes the generator, and so does an aborted
 * `signal`, which does not wait for what the generator awaits. @internal
 */
export async function partsAnswerOf(
	returned: unknown,
	parts: AnyBlueprint,
	host: PartsHost,
): Promise<unknown> {
	const value = await returned;
	const tag = tagOf(value);
	if (tag === "[object Generator]") {
		invalidResponse(
			host.source,
			"a sync generator, where the parts are yielded by an async one",
		);
	}
	if (tag !== "[object AsyncGenerator]") return value;
	const generator = value as AsyncGenerator<unknown, unknown, undefined>;
	const take = async (part: unknown): Promise<void> => {
		const parsed = parseResponse(parts, part);
		if (parsed.issues) host.invalid(parsed.issues);
		host.collect(parsed.value);
		if (host.onPart !== undefined) await host.onPart(parsed.value);
	};
	const until = interruptedBy(host.signal, host.source);
	/** Whether the generator is between a `next` and what it gives. */
	let running = false;
	const settled = () => {
		running = false;
	};
	try {
		for (;;) {
			until.check();
			running = true;
			const next = generator.next();
			next.then(settled, settled);
			const step = await until.wait(next);
			if (step.done) return step.value;
			await until.wait(take(step.value));
		}
	} catch (error) {
		// Its `finally` runs now, or once what it awaits settles; what it
		// throws does not hide the failure.
		const closing = generator.return(undefined).then(ignore, ignore);
		if (running) host.abandon(closing);
		else await closing;
		throw error;
	} finally {
		until.end();
	}
}

/**
 * The `PartsCall` of one `command.run`, keeping what its `onPart` threw: the
 * call rejects with that very value, not with what the layers make of it.
 * @internal
 */
export function partsSinkOf(
	onPart: OnPart | undefined,
	signal: AbortSignal | undefined,
): {
	readonly call: PartsCall;
	/** Rethrows what `onPart` threw, else `error`. */
	rethrow(error: unknown): never;
} {
	let failure: { readonly error: unknown } | undefined;
	return {
		call: {
			signal,
			onPart:
				onPart &&
				(async (part) => {
					try {
						await onPart(part);
					} catch (error) {
						// After an abort, the call rejects with `CallAborted`.
						if (!signal?.aborted) failure = { error };
						throw error;
					}
				}),
		},
		rethrow: (error) => {
			throw failure === undefined ? error : failure.error;
		},
	};
}

/** What a walk over dependencies reads of a use case class. */
interface WalkedUseCase {
	readonly [Kind]?: unknown;
	readonly useCaseName: string;
	readonly parts?: AnyBlueprint | undefined;
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/**
 * The first of `useCases` that answers in parts, or depends on one that does,
 * with the name of the latter. @internal
 */
export function partsReachedBy(
	useCases: object,
): { readonly operation: string; readonly useCase: string } | undefined {
	const seen = new Set<unknown>();
	const reached = (UseCase: WalkedUseCase): string | undefined => {
		if (seen.has(UseCase)) return undefined;
		seen.add(UseCase);
		if (UseCase.parts !== undefined) return UseCase.useCaseName;
		for (const dependency of Object.values(UseCase.dependencies)) {
			const child = dependency as WalkedUseCase;
			if (typeof child !== "function" || child[Kind] !== "use-case") continue;
			const found = reached(child);
			if (found !== undefined) return found;
		}
		return undefined;
	};
	for (const [operation, UseCase] of Object.entries(useCases)) {
		const useCase = reached(UseCase as WalkedUseCase);
		if (useCase !== undefined) return { operation, useCase };
	}
	return undefined;
}
