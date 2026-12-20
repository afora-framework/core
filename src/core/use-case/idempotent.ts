import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isMarked } from "../record/marks";
import { sensitiveKeysOf } from "../record/mask";
import type { RouteDeclaration } from "./types/route.interface";

/** The header that carries the key of a call, in lower case. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/** The path of the first sensitive value `field` holds, at any depth. */
function sensitivePathOf(
	field: BlueprintField | undefined,
	path: readonly string[] = [],
	seen: ReadonlySet<unknown> = new Set(),
): readonly string[] | undefined {
	if (field === undefined || seen.has(field)) return undefined;
	const within = new Set([...seen, field]);
	if (isMarked(field, "sensitive")) return path;
	if (isBlueprintList(field)) return sensitivePathOf(field.item, path, within);
	if (isBlueprintVariant(field)) {
		for (const variant of Object.values(
			field.variants as Readonly<Record<string, BlueprintField>>,
		)) {
			const found = sensitivePathOf(variant, path, within);
			if (found !== undefined) return found;
		}
		return undefined;
	}
	const record = recordFieldOf(field);
	const blueprint = record === undefined ? field : record.record.blueprint;
	if (!isBlueprint(blueprint) || seen.has(blueprint)) return undefined;
	const [declared] = sensitiveKeysOf(blueprint);
	if (declared !== undefined) return [...path, declared];
	for (const [key, value] of Object.entries(blueprint.properties)) {
		const found = sensitivePathOf(
			value as BlueprintField,
			[...path, key],
			new Set([...within, blueprint]),
		);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * The `idempotent` of a use case, or why it cannot be: the digest of the
 * input and the answer are stored, so neither may hold a secret.
 */
export function idempotentDeclarationOf(
	idempotent: unknown,
	operation: {
		readonly blueprint: AnyBlueprint;
		readonly context?: AnyBlueprint | undefined;
		readonly route?: RouteDeclaration | undefined;
	},
): boolean | string {
	if (idempotent === undefined || idempotent === false) return false;
	if (idempotent !== true) return "Expected idempotent to be a boolean.";
	const { blueprint, context, route } = operation;
	if (route?.method === "get") {
		return "idempotent is for an operation that changes something: a get can be repeated as it is.";
	}
	if (Object.keys(route?.setCookie ?? {}).length > 0) {
		return "idempotent stores the answer, and route.setCookie sends a part of it as a credential: an operation that gives tokens cannot be idempotent.";
	}
	for (const [name, value] of [
		["input", blueprint],
		["context", context],
	] as const) {
		const path = sensitivePathOf(value);
		if (path !== undefined) {
			return `idempotent stores a digest of the input and the context, and "${path.join(".")}" of the ${name} is sensitive.`;
		}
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
