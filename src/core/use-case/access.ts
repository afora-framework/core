import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isIdValue } from "../entity/id";
import { isScalarKey } from "./route";
import type { AccessDeclaration, Principal } from "./types/access.interface";

type Obj = Record<string, unknown>;
function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ACCESS_KEYS = ["public", "scopes", "owner", "context", "tenant"];
const PRINCIPAL_VALUE = /^(subject|scopes|claims\.[^.]+)$/;

/**
 * The field of the tenant key in the context of the use case each access was
 * declared for: what its repositories get is the value that field gives.
 */
const tenantFields = new WeakMap<AccessDeclaration, BlueprintField>();

/** The field the use case of `access` handles the key of its tenant with, when its context declares the key. */
export function tenantFieldOf(
	access: AccessDeclaration,
): BlueprintField | undefined {
	return tenantFields.get(access);
}

/** Whether `principal` is a caller: what an authenticator written by hand gives is not typed at run time. */
export function isPrincipal(principal: unknown): principal is Principal {
	return (
		isObject(principal) &&
		typeof principal.subject === "string" &&
		Array.isArray(principal.scopes)
	);
}

/**
 * Whether the caller holds `scope`: everywhere or, with `tenant`, in that
 * tenant. A tenant is looked up among the own keys of `tenants`, as text, and
 * one that is no tenant (absent, an empty text, anything but a text or a
 * number) holds nothing, whatever the caller holds everywhere.
 */
export function holdsScope(
	principal: Principal,
	scope: string,
	tenant?: { readonly value: unknown },
): boolean {
	if (tenant !== undefined && !isTenantValue(tenant.value)) return false;
	if (principal.scopes.includes(scope)) return true;
	if (tenant === undefined) return false;
	const { tenants } = principal;
	const name = String(tenant.value);
	if (!isObject(tenants) || !Object.hasOwn(tenants, name)) return false;
	const held: unknown = tenants[name];
	return Array.isArray(held) && held.includes(scope);
}

/** Whether `value` can name a tenant, as for the scope of a repository. */
export function isTenantValue(value: unknown): boolean {
	return isIdValue(value) && value !== "";
}

/** Whether `access` lets anyone in. */
export function isPublicAccess(
	access: AccessDeclaration,
): access is { readonly public: true } {
	return access.public === true;
}

/**
 * The frozen declaration of `access` for a use case whose input is
 * `blueprint`, or the reason it is not valid. The keys of `context` are
 * and of `tenant` are checked where the context is known: when the use case
 * becomes an operation. `useCaseContext` is the context the use case declares.
 */
export function accessDeclarationOf(
	access: unknown,
	blueprint: AnyBlueprint,
	useCaseContext: AnyBlueprint | undefined,
): AccessDeclaration | string {
	if (!isObject(access)) {
		return "Expected access to be { public: true } or { scopes?, owner?, context?, tenant? }.";
	}
	for (const key of Object.keys(access)) {
		if (!ACCESS_KEYS.includes(key)) return `access has no option "${key}".`;
	}
	const { scopes, owner, context, tenant } = access;
	if (access.public !== undefined && typeof access.public !== "boolean") {
		return "Expected access.public to be a boolean.";
	}
	if (access.public === true) {
		if (Object.keys(access).length > 1) {
			return "access.public leaves no room for scopes, owner, context or tenant: anyone may call.";
		}
		return Object.freeze({ public: true as const });
	}
	if (scopes !== undefined) {
		if (
			!Array.isArray(scopes) ||
			scopes.some((scope) => typeof scope !== "string" || scope === "") ||
			new Set(scopes).size !== scopes.length
		) {
			return "Expected access.scopes to be distinct, non-empty strings.";
		}
	}
	if (owner !== undefined) {
		if (
			!isObject(owner) ||
			Object.keys(owner).some((key) => key !== "input" && key !== "claim") ||
			typeof owner.input !== "string" ||
			(owner.claim !== undefined &&
				(typeof owner.claim !== "string" || owner.claim === ""))
		) {
			return "Expected access.owner to be { input, claim? }.";
		}
		if (!isScalarKey(blueprint, owner.input)) {
			return `access.owner compares "${owner.input}", which is not a scalar key of the input.`;
		}
	}
	if (context !== undefined) {
		if (!isObject(context)) {
			return "Expected access.context to map context keys to values of the caller.";
		}
		for (const [key, value] of Object.entries(context)) {
			if (typeof value !== "string" || !PRINCIPAL_VALUE.test(value)) {
				return `Expected access.context["${key}"] to be "subject", "scopes" or "claims.<name>".`;
			}
		}
	}
	if (tenant !== undefined) {
		if (
			!isObject(tenant) ||
			Object.keys(tenant).join() !== "context" ||
			typeof tenant.context !== "string" ||
			tenant.context === ""
		) {
			return "Expected access.tenant to be { context }: the context key that gives the tenant.";
		}
		if (!Array.isArray(scopes) || scopes.length === 0) {
			return "access.tenant says where the caller holds access.scopes: list at least one scope.";
		}
	}
	const declared = Object.freeze({
		...(scopes === undefined
			? {}
			: { scopes: Object.freeze([...(scopes as string[])]) }),
		...(owner === undefined
			? {}
			: { owner: Object.freeze({ ...(owner as { input: string }) }) }),
		...(context === undefined
			? {}
			: { context: Object.freeze({ ...context }) }),
		...(tenant === undefined
			? {}
			: { tenant: Object.freeze({ ...(tenant as { context: string }) }) }),
	}) as AccessDeclaration;
	if (tenant !== undefined && useCaseContext !== undefined) {
		const key = (tenant as { context: string }).context;
		if (Object.hasOwn(useCaseContext.properties, key)) {
			tenantFields.set(
				declared,
				useCaseContext.properties[key] as BlueprintField,
			);
		}
	}
	return declared;
}
