import { isBlueprint } from "../blueprint/is-blueprint";
import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { Kind } from "../symbols/kind";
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

/** Whether `execute` is written as `async *execute()`. @internal */
export const isAsyncGeneratorFunction = (execute: unknown): boolean =>
	tagOf(execute) === "[object AsyncGeneratorFunction]";

/**
 * Throws when a use case without `parts` answered with an async generator,
 * which its declaration could not tell: a function returned it. @internal
 */
export function refuseGenerator(returned: unknown, source: string): void {
	if (tagOf(returned) !== "[object AsyncGenerator]") return;
	throw new Exception({
		layer: ExceptionLayers.UseCase,
		name: "InvalidUseCaseResponse",
		source,
		message:
			"Invalid UseCase response: a generator, from a use case that declares no parts.",
		details: { issues: [] },
	});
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
