import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { isRecordClass } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { parseField } from "../parse/parse";
import { isProperty } from "../property/is-property";
import { sensitivePathOf } from "../record/sensitive";
import { Kind } from "../symbols/kind";
import { flagEngine } from "./call";
import { InvalidFlagDeclaration } from "./exceptions";
import { FlagEngineKey } from "./key";
import type { Flag, FlagInputOf } from "./types/flags.interface";

const FLAG_NAME = /^[A-Za-z_$][\w$]*$/;

/** What `flagOf` takes: the value is a `field` or a `blueprint`, one of the two. */
type FlagSettings<Name extends string, Field extends BlueprintField> = {
	readonly name: Name;
	readonly default: NoInfer<FlagInputOf<Field>>;
	/** Whether a client may be told of it. `false` by default. */
	readonly visible?: boolean;
} & (
	| { readonly field: Field; readonly blueprint?: undefined }
	| { readonly blueprint: Field; readonly field?: undefined }
);

/**
 * Declares a flag: a value of any field or blueprint, so a setting per
 * tenant is a flag too.
 *
 * @throws {@link InvalidFlagDeclaration} when the name is not an identifier, the field is missing or the default does not pass it.
 *
 * @experimental
 */
export function flagOf<const Name extends string, Field extends BlueprintField>(
	settings: FlagSettings<Name, Field>,
): Flag<Name, Field> {
	const { name, visible = false } = settings ?? {};
	const fail = (reason: string): never => {
		throw new InvalidFlagDeclaration({
			source: typeof name === "string" ? name : "flagOf",
			details: { reason },
		});
	};
	if (typeof name !== "string" || !FLAG_NAME.test(name)) {
		fail("Expected the name of a flag to be an identifier.");
	}
	if (typeof visible !== "boolean") fail("Expected visible to be a boolean.");
	if ((settings.field === undefined) === (settings.blueprint === undefined)) {
		fail("Expected either a field or a blueprint.");
	}
	const field = (settings.field ?? settings.blueprint) as Field;
	if (
		!isProperty(field) &&
		!isBlueprint(field) &&
		!isBlueprintList(field) &&
		!isBlueprintVariant(field) &&
		!isRecordClass(field)
	) {
		fail("Expected the field to be a property, a blueprint or a record.");
	}
	const parsed = parseField(field, settings.default, ["default"], name, true);
	if (parsed.issues) fail("The default does not pass the field of the flag.");
	// A client is given the values of a visible flag as they are.
	if (visible && sensitivePathOf(field as never) !== undefined) {
		fail("A visible flag cannot hold a sensitive value: a client reads it.");
	}
	return Object.freeze({
		[Kind]: "flag" as const,
		name,
		field,
		default: (parsed as { value: Flag<Name, Field>["default"] }).value,
		visible,
		[FlagEngineKey]: flagEngine,
	});
}
