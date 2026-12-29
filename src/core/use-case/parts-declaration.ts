// The checks of a `parts` declaration, apart from the running of one, so that
// `contractOf`, and with it the client entry, reaches nothing else.

import { isBlueprint } from "../blueprint/is-blueprint";
import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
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
