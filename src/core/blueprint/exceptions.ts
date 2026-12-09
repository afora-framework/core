import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";

/**
 * A plugin declares a key the blueprint context reserves (`source` is the
 * plugin name), or a blueprint declares `__proto__`, `constructor` or
 * `prototype` (`source` is `"blueprint"`).
 */
export const ReservedBlueprintKey = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "ReservedBlueprintKey",
	message: ({ key }: { readonly key: string }, source) =>
		source === "blueprint"
			? `"${key}" is reserved and cannot be a key of a blueprint.`
			: `"${key}" is reserved and cannot be a plugin property.`,
});

/** `variantOf` was given something it cannot make a field of; `reason` says what. */
export const InvalidBlueprintVariant = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "InvalidBlueprintVariant",
	message: ({
		key,
		reason,
	}: {
		readonly key: string;
		readonly reason: string;
	}) => `The variant field of key "${key}" cannot be declared: ${reason}.`,
});

/** A blueprint picks a key that no plugin provides. */
export const UndeclaredBlueprintProperty = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "UndeclaredBlueprintProperty",
	message: ({ key }: { readonly key: string }) =>
		`Property "${key}" of the blueprint is not declared.`,
});

/**
 * `parse` of a blueprint, a list or a variant got a value that `safeParse`
 * rejects; `details.issues` holds every issue (not enumerable), and the
 * message comes from the first. `source` is `"blueprint"`, `"list"` or
 * `"variant"`.
 */
export const InvalidBlueprintValue = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "InvalidBlueprintValue",
	message: (
		{
			key,
			errors,
		}: {
			readonly key: string;
			readonly errors: readonly string[];
			readonly issues: readonly Issue[];
		},
		source,
	) =>
		`Invalid value for ${key ? `"${key}" of ` : ""}the ${source}: ${errors.join("; ")}`,
});
