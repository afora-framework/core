import { holdsScope, isPrincipal } from "./access";
import type { AccessDeclaration, Principal } from "./types/access.interface";

/** Who calls each use case, by instance: only an output gives a caller. */
const callers = new WeakMap<object, Principal>();

/** Keeps `principal` as the caller of `useCase`, for its steps. */
export function rememberCaller(useCase: object, principal: unknown): void {
	if (isPrincipal(principal)) callers.set(useCase, principal);
}

/** What `callerHolds` reads of a use case. */
interface CalledUseCase {
	readonly context: unknown;
	readonly constructor: object;
}

/**
 * Whether the caller of `useCase` holds `scope`: in the tenant its
 * `access.tenant` names in its context, or everywhere. Without a caller (a
 * job, a call in process) nobody holds anything.
 */
export function callerHolds(useCase: CalledUseCase, scope: unknown): boolean {
	const principal = callers.get(useCase);
	if (principal === undefined || typeof scope !== "string" || scope === "") {
		return false;
	}
	const { access } = useCase.constructor as {
		readonly access?: AccessDeclaration;
	};
	if (access === undefined || access.public === true || !access.tenant) {
		return holdsScope(principal, scope);
	}
	const { context } = useCase;
	const key = access.tenant.context;
	const value =
		typeof context === "object" &&
		context !== null &&
		Object.hasOwn(context, key)
			? (context as Readonly<Record<string, unknown>>)[key]
			: undefined;
	return holdsScope(principal, scope, { value });
}
