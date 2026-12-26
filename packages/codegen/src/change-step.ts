import { recordPlugin } from "./catalog";
import { maskedKeysOf } from "./encrypted";
import { flagOf } from "./graph";
import { parseFields } from "./model";
import type { Decl, Scope } from "./scope";

type Json = Readonly<Record<string, unknown>>;
type Fail = (code: string, message: string, field?: string) => void;

/** The fields of a `change` of the keys an object gives. */
const FROM_SHAPE = {
	required: ["change", "from", "keys"],
	optional: ["clear", "trim", "as"],
} as const;

/** Whether a `change` step takes its values from an object, one for each of `keys`. */
const changesFrom = (step: Json): boolean =>
	Object.hasOwn(step, "from") || Object.hasOwn(step, "keys");

/** The fields `step` requires and may add, when it changes the keys an object gives. */
export function changeShapeOf(step: Json): typeof FROM_SHAPE | undefined {
	return Object.hasOwn(step, "change") && changesFrom(step)
		? FROM_SHAPE
		: undefined;
}

/** The field of a `change` step that holds what it sets. */
export const changeSourceOf = (step: Json): "from" | "value" =>
	changesFrom(step) ? "from" : "value";

/** Whether `decl` declares `key` as one that may have no value. */
export function isOptionalKey(decl: Decl, key: string, scope: Scope): boolean {
	const field = parseFields(decl.spec.fields, [], [])?.[key];
	// A key of a record plugin: the core knows whether it is optional.
	if (!field) return true;
	if (field.optional) return true;
	if (field.kind !== "type") return false;
	const property = scope.decls.get(field.type);
	// What a class written by hand accepts is not in the spec.
	return (
		property?.kind === "property" &&
		(property.spec.optional === true || property.spec.opaque === true)
	);
}

/** Whether `decl`, its fields or its record plugins say that `key` is sensitive. */
function isSensitiveKey(decl: Decl, key: string, scope: Scope): boolean {
	const field = parseFields(decl.spec.fields, [], [])?.[key];
	const listed = (value: unknown): readonly unknown[] =>
		Array.isArray(value) ? value : [];
	return (
		maskedKeysOf(decl.spec).includes(key) ||
		(field !== undefined && flagOf(field, "sensitive", scope)) ||
		listed(decl.spec.plugins).some(
			(name) =>
				typeof name === "string" &&
				recordPlugin(name)?.sensitive.includes(key) === true,
		)
	);
}

/**
 * Checks the keys of a `change` step and how it clears them, as the core
 * does; `known` is the record or entity an earlier step built, with its
 * change keys.
 */
export function checkChangeStep(
	step: Json,
	known: { readonly decl: Decl; readonly keys: readonly string[] } | undefined,
	scope: Scope,
	fail: Fail,
): void {
	const several = changesFrom(step);
	const field = several ? "keys" : "key";
	const keys = (several ? step.keys : [step.key]) as readonly unknown[];
	if (
		!Array.isArray(keys) ||
		keys.length === 0 ||
		keys.some((key) => typeof key !== "string" || key === "")
	) {
		fail(
			"invalid_step",
			several
				? "change.keys must be a list of change keys."
				: "change.key must be a string.",
			field,
		);
		return;
	}
	if (new Set(keys).size !== keys.length) {
		fail("invalid_step", "change.keys must name each key once.", field);
	}
	for (const flag of ["ifPresent", "trim"]) {
		if (step[flag] !== undefined && typeof step[flag] !== "boolean") {
			fail("invalid_step", `change.${flag} must be a boolean.`, flag);
		}
	}
	const { clear } = step;
	if (clear !== undefined && clear !== "null" && clear !== "empty") {
		fail("invalid_step", 'change.clear must be "null" or "empty".', "clear");
	}
	if (!known) return;
	const { decl } = known;
	const unknown = keys.filter((key) => !known.keys.includes(key as string));
	for (const key of unknown) {
		fail(
			"invalid_change_key",
			`"${String(key)}" is not a change key of ${decl.name}.`,
			field,
		);
	}
	for (const key of several ? keys : []) {
		if (isSensitiveKey(decl, key as string, scope)) {
			fail(
				"invalid_change_key",
				`"${String(key)}" is sensitive: a change of several keys does not take it, change it with key and value.`,
				field,
			);
		}
	}
	if (
		unknown.length === 0 &&
		clear !== undefined &&
		!keys.some((key) => isOptionalKey(decl, key as string, scope))
	) {
		fail(
			"invalid_step",
			several
				? `change.clear needs an optional key, and every one of change.keys is required in ${decl.name}.`
				: `change.clear needs an optional key, and "${String(keys[0])}" is required in ${decl.name}.`,
			"clear",
		);
	}
}
