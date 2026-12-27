import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { sensitivePathOf } from "../record/sensitive";
import { idempotentSettingOf } from "./idempotent";
import type { RouteDeclaration } from "./types/route.interface";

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
		const path = value && sensitivePathOf(value);
		if (path !== undefined) {
			return `idempotent stores a digest of the input and the context, and "${path}" of the ${name} is sensitive.`;
		}
	}
	return true;
}
