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
import { idempotentSettingOf } from "./idempotent";
import type { RouteDeclaration } from "./types/route.interface";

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
 * The `idempotent` of a use case, or why it cannot be: what
 * `idempotentSettingOf` checks, and that neither the input nor the context,
 * whose digest is stored, holds a secret.
 */
export function idempotentDeclarationOf(
	idempotent: unknown,
	operation: {
		readonly blueprint: AnyBlueprint;
		readonly context?: AnyBlueprint | undefined;
		readonly route?: RouteDeclaration | undefined;
	},
): boolean | string {
	const declared = idempotentSettingOf(idempotent, operation.route);
	if (declared !== true) return declared;
	for (const [name, value] of [
		["input", operation.blueprint],
		["context", operation.context],
	] as const) {
		const path = sensitivePathOf(value);
		if (path !== undefined) {
			return `idempotent stores a digest of the input and the context, and "${path.join(".")}" of the ${name} is sensitive.`;
		}
	}
	return true;
}
