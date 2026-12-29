import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import {
	ApplicationFlagsKey,
	engineOf,
	type FlagsHeld,
	type FlagsHolder,
} from "../flags/key";
import { resolveLogger } from "../logger/logger";
import { parseField } from "../parse/parse";
import {
	ApplicationRuntimeKey,
	type RuntimeHolder,
	withApplicationRuntime,
} from "../runtime-scope";
import {
	holdsScope,
	isPrincipal,
	isPublicAccess,
	isTenantValue,
} from "../use-case/access";
import { EmailNotVerified } from "../use-case/exceptions";
import type { CheckedTenant } from "../use-case/scope";
import { scopeContextKeysOf, tenantAccessIssue } from "../use-case/tenant";
import type {
	AccessDeclaration,
	Principal,
} from "../use-case/types/access.interface";
import type { AnyUseCaseClass, UseCaseCollection } from "../use-case/use-case";
import { coerceTextValues } from "./coerce";
import {
	FlagUnavailable,
	Forbidden,
	InvalidOutputStage,
	SecondFactorRequired,
	Unauthenticated,
} from "./exceptions";
import type { OperationCallOptions } from "./types/output.interface";

/** The `invoke` of the operations whose use case asks who calls, as the output made them. */
export const guardedInvoke = new WeakSet<object>();

/**
 * The context of the use case of an operation, by its `invoke`, when its
 * command declares one too and hands it the keys both have.
 */
export const handedContext = new WeakMap<object, AnyBlueprint>();

/** What a guard lets through. */
interface GuardedCall {
	/** What `command.run` takes: the call options without the caller. */
	readonly options: { readonly context?: unknown } | undefined;
	/** The tenant the caller was checked in, with `access.tenant`. */
	readonly tenant?: CheckedTenant;
}

/** The check of an `access`, and the tenant it is made in. */
interface AccessGuard {
	readonly check: (
		input: unknown,
		options: OperationCallOptions | undefined,
	) => GuardedCall;
	/** The tenant of a call of `principal`, as `check` reads it; absent without `access.tenant`. */
	readonly tenantOf?: (principal: Principal, context: unknown) => CheckedTenant;
}

/** The tenant a call names, read from its context; its value is `undefined` when it names none. */
type TenantReader = (
	context: Readonly<Record<string, unknown>>,
) => CheckedTenant;

/**
 * Reads the tenant of `access` from the context of a call, in the form the
 * repositories get it: through the field of each context that handles it in
 * the run, as many times. The command parses its context, when it declares
 * one, and the use case parses its own. `undefined` without `access.tenant`.
 * The scoped repositories `dependencies` reach must read the same key.
 */
function tenantReaderOf(
	id: string,
	access: Exclude<AccessDeclaration, { readonly public: true }>,
	ofCommand: AnyBlueprint | undefined,
	ofUseCase: AnyBlueprint | undefined,
	dependencies: UseCaseCollection,
): TenantReader | undefined {
	if (access.tenant === undefined) return undefined;
	const key = access.tenant.context;
	const issue = tenantAccessIssue(access, dependencies);
	if (issue !== undefined) {
		throw new InvalidOutputStage({
			source: id,
			details: { reason: `The access of ${id}: ${issue}` },
		});
	}
	const context = ofCommand ?? ofUseCase;
	if (!context || !Object.hasOwn(context.properties, key)) {
		throw new InvalidOutputStage({
			source: id,
			details: {
				reason: `The access of ${id} reads the tenant from the context key "${key}", which the context of the operation does not declare.`,
			},
		});
	}
	const fields = [ofCommand, ofUseCase].flatMap((blueprint) =>
		blueprint !== undefined && Object.hasOwn(blueprint.properties, key)
			? [blueprint.properties[key] as BlueprintField]
			: [],
	);
	return (given) => ({ key, value: handledValue(fields, given, key, id) });
}

/**
 * The value of `key` in the context `given`, as the use case gets it: through
 * each of `fields` in turn; `undefined` when one refuses it.
 */
function handledValue(
	fields: readonly BlueprintField[],
	given: Readonly<Record<string, unknown>>,
	key: string,
	source: string,
): unknown {
	let value: unknown = Object.hasOwn(given, key) ? given[key] : undefined;
	for (const field of fields) {
		if (value === undefined || value === null) break;
		const parsed = parseField(field, value, [key], source);
		value = parsed.issues === undefined ? parsed.value : undefined;
	}
	return value;
}

/**
 * The gate of `access.flag` of the operation `id`, made once, or `undefined`
 * without one. It reads the flag for the caller and gives the flags of the
 * call, which its use cases read too. It fails closed: `FlagUnavailable`
 * when the flag is not one of the use case or of its application, its
 * provider fails or its rules cannot be read, and `Forbidden` when it is not on.
 */
export function flagGateOf(
	id: string,
	UseCase: AnyUseCaseClass,
	ofCommand?: AnyBlueprint,
):
	| ((
			principal: Principal | null | undefined,
			context: unknown,
			tenant?: CheckedTenant,
	  ) => Promise<FlagsHeld>)
	| undefined {
	const name = UseCase.access?.flag;
	if (name === undefined) return undefined;
	const own = UseCase.flags?.find((flag) => flag.name === name);
	const [key, ...others] = scopeContextKeysOf(UseCase.dependencies);
	const fields = [ofCommand, UseCase.context].flatMap((blueprint) =>
		key !== undefined && blueprint && Object.hasOwn(blueprint.properties, key)
			? [blueprint.properties[key] as BlueprintField]
			: [],
	);
	return async (principal, context, tenant) => {
		const application = (UseCase as FlagsHolder)[ApplicationFlagsKey];
		const flag =
			own ??
			(application && Object.hasOwn(application.flags, name)
				? application.flags[name]
				: undefined);
		const engine = engineOf(flag);
		if (!flag || !engine) throw new FlagUnavailable({ source: id });
		const held = engine.hold(application?.provider, {
			principal,
			tenant:
				tenant?.value ??
				(key !== undefined &&
				others.length === 0 &&
				typeof context === "object" &&
				context !== null
					? handledValue(fields, context as Record<string, unknown>, key, id)
					: undefined),
		});
		const read = () => held.read(flag, resolveLogger(undefined, UseCase));
		const runtime = (UseCase as RuntimeHolder)[ApplicationRuntimeKey];
		const { value, failed } = await (runtime === undefined
			? read()
			: withApplicationRuntime(runtime, read));
		if (failed) throw new FlagUnavailable({ source: id });
		if (value !== true) {
			throw new Forbidden({ source: id, details: { reason: "flag" } });
		}
		return held;
	};
}

/** Reads `subject`, `scopes` or `claims.<name>` of a principal. */
export function readerOf(path: string): (principal: Principal) => unknown {
	if (path === "subject") return (principal) => principal.subject;
	if (path === "scopes") return (principal) => [...principal.scopes];
	const claim = path.slice("claims.".length);
	return (principal) =>
		principal.claims && Object.hasOwn(principal.claims, claim)
			? principal.claims[claim]
			: undefined;
}

/** No value: an owner the input or the caller does not give, or one its property rejects. */
const NO_OWNER = Symbol("no owner");

/**
 * The owner value a call names: `given` through the pipeline of its field
 * (`preHandle`, validation, `afterHandle`), so what is compared is what the
 * use case acts on (an email trimmed and lowercased, a slug slugified), or
 * `NO_OWNER` when the field rejects it. The value is parsed as given, as
 * the use case parses it: a sink coerces its text before the call.
 */
function canonicalOwnerOf(
	field: BlueprintField | undefined,
	given: unknown,
	key: string,
	source: string,
): unknown {
	if (given === undefined || given === null) return NO_OWNER;
	const parsed = parseField(field, given, [key], source);
	return parsed.issues === undefined &&
		parsed.value !== undefined &&
		parsed.value !== null
		? parsed.value
		: NO_OWNER;
}

/**
 * Whether the caller's `expected` value is the owner `canonical` names. The
 * claim (or subject) is compared as it was issued, not normalized: a token
 * whose claim only becomes the owner's value once trimmed, lowercased or
 * slugified names another identity, so the authenticator must issue the
 * canonical value. A claim that is not a string, a number or a boolean
 * never matches.
 */
function isOwner(canonical: unknown, expected: unknown): boolean {
	if (canonical === NO_OWNER) return false;
	if (
		typeof expected !== "string" &&
		typeof expected !== "number" &&
		typeof expected !== "boolean"
	) {
		return false;
	}
	if (
		typeof canonical !== "string" &&
		typeof canonical !== "number" &&
		typeof canonical !== "boolean"
	) {
		return false;
	}
	return String(canonical) === String(expected);
}

/**
 * The check of `access` for the operation `id`, made once: given the input
 * and the options of a call, it throws `Unauthenticated` or `Forbidden`, or
 * gives the options to run the command with (the context filled from the
 * caller) and the tenant it checked, which every use case of the call must
 * work in. `owner` compares the caller with the owner value of `input` after
 * the pipeline of its field, the value the use case acts on (see `isOwner`). With
 * `tenant`, a scope counts when the caller holds it everywhere or in the
 * tenant of the call, and a call that names no tenant is refused. Throws
 * `InvalidOutputStage` when `access.context` or `access.tenant` names a key
 * the context of the operation does not have: `ofCommand`, the one the
 * command declares, or `ofUseCase`, and when the scoped repositories
 * `dependencies` reach read the tenant from another key.
 */
export function accessGuardOf(
	id: string,
	access: AccessDeclaration,
	ofCommand: AnyBlueprint | undefined,
	ofUseCase: AnyBlueprint | undefined,
	input: AnyBlueprint,
	dependencies: UseCaseCollection = {},
): AccessGuard {
	if (isPublicAccess(access)) {
		return {
			check: (_input, options) => ({
				options:
					options === undefined ? undefined : { context: options.context },
			}),
		};
	}
	const context = ofCommand ?? ofUseCase;
	const scopes = access.scopes ?? [];
	const owner = access.owner;
	const ownerOf = owner
		? readerOf(owner.claim === undefined ? "subject" : `claims.${owner.claim}`)
		: undefined;
	const ownerField = owner
		? (input.properties[owner.input] as BlueprintField | undefined)
		: undefined;
	const fills = Object.entries(access.context ?? {}).map(
		([key, path]) => [key, readerOf(path)] as const,
	);
	for (const [key] of fills) {
		if (!context || !Object.hasOwn(context.properties, key)) {
			throw new InvalidOutputStage({
				source: id,
				details: {
					reason: `The access of ${id} fills the context key "${key}", which the context of the operation does not declare.`,
				},
			});
		}
	}
	const tenantOf = tenantReaderOf(
		id,
		access,
		ofCommand,
		ofUseCase,
		dependencies,
	);
	/** The context of the call, the keys of `access.context` filled from the caller. */
	const filledFrom = (
		principal: Principal,
		given: unknown,
	): Record<string, unknown> => {
		const filled: Record<string, unknown> = {
			...(typeof given === "object" && given !== null ? given : {}),
		};
		for (const [key, read] of fills) {
			const value = read(principal);
			if (value === undefined) delete filled[key];
			// A subject or a claim is text; the key it fills may be a number.
			else if (typeof value === "string" && context) {
				filled[key] = coerceTextValues(context, { [key]: value })[key];
			} else filled[key] = value;
		}
		return filled;
	};
	const check: AccessGuard["check"] = (value, options) => {
		const principal = options?.principal;
		if (!isPrincipal(principal)) throw new Unauthenticated({ source: id });
		// The same object is checked here and given to the command.
		const filled =
			fills.length > 0 || tenantOf !== undefined
				? filledFrom(principal, options?.context)
				: undefined;
		const tenant = filled && tenantOf?.(filled);
		if (scopes.length > 0) {
			if (tenant !== undefined && !isTenantValue(tenant.value)) {
				throw new Forbidden({ source: id, details: { reason: "tenant" } });
			}
			const missing = scopes.filter(
				(scope) => !holdsScope(principal, scope, tenant),
			);
			if (missing.length > 0) {
				throw new Forbidden({
					source: id,
					details: { reason: "scope", scopes: missing },
				});
			}
		}
		if (owner && ownerOf) {
			const expected = ownerOf(principal);
			const given =
				typeof value === "object" && value !== null
					? (value as Record<string, unknown>)[owner.input]
					: undefined;
			const canonical = canonicalOwnerOf(ownerField, given, owner.input, id);
			if (!isOwner(canonical, expected)) {
				throw new Forbidden({ source: id, details: { reason: "owner" } });
			}
		}
		// Then what the caller can still do: whoever may not do this at all is
		// not told to sign in again or to verify an email.
		if (access.secondFactor === true && principal.secondFactor !== true) {
			throw new SecondFactorRequired({ source: id });
		}
		if (access.verified === true && principal.emailVerified !== true) {
			throw new EmailNotVerified({ source: id });
		}
		if (filled !== undefined) {
			return { options: { context: filled }, ...(tenant ? { tenant } : {}) };
		}
		return {
			options:
				options?.context === undefined
					? undefined
					: { context: options.context },
		};
	};
	return tenantOf === undefined
		? { check }
		: {
				check,
				tenantOf: (principal, given) => tenantOf(filledFrom(principal, given)),
			};
}
