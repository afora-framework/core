import type { RouteDeclaration } from "./types/route.interface";

/** The header that carries the key of a call, in lower case. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/**
 * The `idempotent` of a contract or a use case with `route`, or why it cannot
 * be. Reads no blueprint, so that a client takes nothing more: the use case
 * also checks its input (`idempotentDeclarationOf`).
 */
export function idempotentSettingOf(
	idempotent: unknown,
	route: RouteDeclaration | undefined,
): boolean | string {
	if (idempotent === undefined || idempotent === false) return false;
	if (idempotent !== true) return "Expected idempotent to be a boolean.";
	if (route?.method === "get") {
		return "idempotent is for an operation that changes something: a get can be repeated as it is.";
	}
	if (Object.keys(route?.setCookie ?? {}).length > 0) {
		return "idempotent stores the answer, and route.setCookie sends a part of it as a credential: an operation that gives tokens cannot be idempotent.";
	}
	if (
		Object.values(route?.headers ?? {}).some(
			(name) => name.toLowerCase() === IDEMPOTENCY_HEADER,
		)
	) {
		return "route.headers reads the header Idempotency-Key, which idempotent takes for itself.";
	}
	return true;
}
