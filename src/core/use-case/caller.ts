import { Forbidden } from "../output/exceptions";
import { holdsScope, isPrincipal, isTenantValue } from "./access";
import type { CheckedTenant } from "./scope";
import type { AccessDeclaration, Principal } from "./types/access.interface";

/** Who calls each use case, by instance: only an output gives a caller. */
const callers = new WeakMap<object, Principal>();

/** Keeps `principal` as the caller of `useCase`, for its steps. */
export function rememberCaller(useCase: object, principal: unknown): void {
	if (isPrincipal(principal)) callers.set(useCase, principal);
}

/** Who calls `useCase`; `undefined` for a job or a call in process. */
export const callerOf = (useCase: object): Principal | undefined =>
	callers.get(useCase);

/** The functions of `run` steps that get who calls, as `principal`. */
const readers = new WeakSet<object>();

/** What the function of a `run` step gets after its args, when it reads who calls. */
export interface CallerOptions {
	readonly context: unknown;
	readonly dependencies: Readonly<Record<string, unknown>>;
	readonly principal: Principal | undefined;
}

/** Marks `fn`, the function of a `run` step of a standard use case, to get who calls. */
export function readsCaller<Fn extends object>(fn: Fn): Fn {
	readers.add(fn);
	return fn;
}

/** Whether `readsCaller` marked `fn`. */
export const isCallerReader = (fn: object): boolean => readers.has(fn);

/**
 * Throws `Forbidden` when `context`, the one a use case of the call parsed,
 * gives another tenant than `checked`, the one its caller was checked in: a
 * property may handle a value it already handled into another one. A context
 * without the key gives no tenant, so a scoped repository refuses it.
 */
export function assertTenantOfCall(
	source: string,
	checked: CheckedTenant | undefined,
	context: object | undefined,
): void {
	if (checked === undefined || context === undefined) return;
	if (!Object.hasOwn(context, checked.key)) return;
	const value = (context as Readonly<Record<string, unknown>>)[checked.key];
	if (value === undefined) return;
	// As text, as `holdsScope` looks a tenant up.
	if (isTenantValue(value) && String(value) === String(checked.value)) return;
	throw new Forbidden({ source, details: { reason: "tenant" } });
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
