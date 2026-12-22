import { isOptionalField } from "../../blueprint/is-optional";
import type { AnyRecordClass } from "../../blueprint/types/blueprint.interface";
import type { Issue } from "../../parse/types/parse.interface";
import {
	isComputedValue,
	isLiteralEscape,
	isPlain,
	parseReference,
} from "./references";

type Method = (...args: unknown[]) => unknown;
type Json = Readonly<Record<string, unknown>>;

/** The fields of a `change` of the keys an object gives. */
const FROM_SHAPE = {
	required: ["change", "from", "keys"],
	optional: ["clear", "trim", "as"],
} as const;

/** Whether a `change` step takes its values from an object, one for each of `keys`. */
export function changesFrom(step: Json): boolean {
	return Object.hasOwn(step, "from") || Object.hasOwn(step, "keys");
}

/** The fields `step` requires and may add, when it changes the keys an object gives. */
export function changeShapeOf(step: Json): typeof FROM_SHAPE | undefined {
	return Object.hasOwn(step, "change") && changesFrom(step)
		? FROM_SHAPE
		: undefined;
}

/** Whether `Class` declares `key` as one that may have no value; `undefined` when it has no such key. */
function isOptionalKey(Class: AnyRecordClass, key: string): boolean {
	const field = Class.blueprint.properties[key];
	return field !== undefined && isOptionalField(field);
}

/** The key of `keys` that `Class` declares sensitive, which a change of several keys never takes. */
function sensitiveOf(
	Class: unknown,
	keys: readonly unknown[],
): string | undefined {
	const { options } = Object(Class) as {
		readonly options?: { readonly sensitive?: readonly string[] };
	};
	return keys.find((key) => options?.sensitive?.includes(key as string)) as
		| string
		| undefined;
}

const sensitiveReason = (key: string): string =>
	`"${key}" is sensitive: a change of several keys does not take it, change it with key and value.`;

/** Why a `clear` that reaches no optional key of `Class` is refused; `undefined` when it reaches one. */
function clearReason(
	Class: AnyRecordClass,
	keys: readonly unknown[],
	{ clear }: Json,
	several: boolean,
): string | undefined {
	if (
		clear === undefined ||
		keys.some((key) => isOptionalKey(Class, key as string))
	) {
		return undefined;
	}
	const { name } = Class as unknown as { readonly name: string };
	return several
		? `change.clear needs an optional key, and every one of change.keys is required in ${name}.`
		: `change.clear needs an optional key, and "${String(keys[0])}" is required in ${name}.`;
}

/**
 * Checks the keys of a `change` step and how it clears them; `known` is the
 * class of its record, when an earlier step built it.
 */
export function checkChangeKeys(
	step: Json,
	known: AnyRecordClass | undefined,
	fail: (code: "invalid_step" | "invalid_change_key", reason: string) => void,
): void {
	const several = changesFrom(step);
	const keys = (several ? step.keys : [step.key]) as readonly unknown[];
	if (several && (!Array.isArray(keys) || keys.length === 0)) {
		fail("invalid_step", "change.keys must be a list of change keys.");
		return;
	}
	if (keys.some((key) => typeof key !== "string" || key === "")) {
		fail(
			"invalid_step",
			several
				? "change.keys must be a list of change keys."
				: "change.key must be a string.",
		);
	}
	if (new Set(keys).size !== keys.length) {
		fail("invalid_step", "change.keys must name each key once.");
	}
	for (const flag of ["ifPresent", "trim"]) {
		if (step[flag] !== undefined && typeof step[flag] !== "boolean") {
			fail("invalid_step", `change.${flag} must be a boolean.`);
		}
	}
	const { clear } = step;
	if (clear !== undefined && clear !== "null" && clear !== "empty") {
		fail("invalid_step", 'change.clear must be "null" or "empty".');
	}
	if (known === undefined) return;
	const { name, options } = known as unknown as {
		readonly name: string;
		readonly options?: { readonly change?: readonly string[] };
	};
	for (const key of keys) {
		if (!(options?.change ?? []).includes(key as string)) {
			fail(
				"invalid_change_key",
				`"${String(key)}" is not a change key of ${name}.`,
			);
		}
	}
	const sensitive = several ? sensitiveOf(known, keys) : undefined;
	if (sensitive !== undefined) {
		fail("invalid_change_key", sensitiveReason(sensitive));
	}
	const unclearable = clearReason(known, keys, step, several);
	if (unclearable !== undefined) fail("invalid_step", unclearable);
}

/** What a step gives a key for `given`: trimmed, and `undefined` when `clear` says it is no value. */
function clearedValue(given: unknown, { clear, trim }: Json): unknown {
	const value =
		trim === true && typeof given === "string" ? given.trim() : given;
	return (value === null && clear !== undefined) ||
		(value === "" && clear === "empty")
		? undefined
		: value;
}

/** Where in the input `raw`, a value of a step, comes from; `undefined` when it is made of anything else. */
function inputPathOf(raw: unknown): readonly string[] | undefined {
	const reference = typeof raw === "string" ? parseReference(raw) : undefined;
	return reference?.root === "input" ? reference.path : undefined;
}

/** Where in the input the value of `key` comes from, in the `from` of a step. */
function inputPathIn(
	from: unknown,
	key: string,
): readonly string[] | undefined {
	if (isPlain(from) && !isLiteralEscape(from) && !isComputedValue(from)) {
		return inputPathOf(from[key]);
	}
	const path = inputPathOf(from);
	return path && [...path, key];
}

/**
 * Runs a `change` step on `record`, and gives whether it changed something: a
 * key whose value is absent is left as it is with `ifPresent`, and always when
 * the values come from an object. A key is cleared by changing it to
 * `undefined`. A required one is refused before anything changes: through
 * `refuse`, with an issue for each, when the input gave the empty value, and by
 * the record otherwise, as any change.
 */
export async function runChange(
	step: Json,
	record: Json,
	value: (raw: unknown) => unknown,
	invalid: (reason: string) => never,
	refuse: (issues: readonly Issue[]) => never,
): Promise<boolean> {
	const Class = record.constructor as unknown as AnyRecordClass | undefined;
	const several = changesFrom(step);
	/** The issue of a required key that the input empties. */
	const emptied = (
		key: string,
		path: readonly string[] | undefined,
	): Issue[] =>
		path === undefined ||
		Class?.blueprint === undefined ||
		isOptionalKey(Class, key)
			? []
			: [{ code: "required", message: "is required", path, source: key }];
	const checkClear = (keys: readonly unknown[]) => {
		if (Class?.blueprint === undefined) return;
		const reason = clearReason(Class, keys, step, several);
		if (reason !== undefined) invalid(reason);
	};
	const namespace = record.change as Record<string, Method> | undefined;
	const change = (key: string): Method => {
		if (
			typeof namespace !== "object" ||
			namespace === null ||
			typeof namespace[key] !== "function"
		) {
			invalid(`"${key}" is not a change key of the record.`);
		}
		return (namespace as Record<string, Method>)[key] as Method;
	};
	if (!several) {
		const key = step.key as string;
		const set = change(key);
		checkClear([key]);
		const given = value(step.value);
		if (step.ifPresent === true && given === undefined) return false;
		const next = clearedValue(given, step);
		if (given !== undefined && next === undefined) {
			const issues = emptied(key, inputPathOf(step.value));
			if (issues.length > 0) refuse(issues);
		}
		await set(next);
		return true;
	}
	const sensitive = sensitiveOf(
		record.constructor,
		step.keys as readonly string[],
	);
	if (sensitive !== undefined) invalid(sensitiveReason(sensitive));
	const methods = (step.keys as readonly string[]).map(
		(key) => [key, change(key)] as const,
	);
	checkClear(step.keys as readonly string[]);
	const from = value(step.from);
	if (from === undefined) return false;
	if (!isPlain(from)) invalid("change.from must resolve to an object.");
	const given = methods.flatMap(([key, set]) => {
		const held = Object.hasOwn(from as Json, key)
			? (from as Json)[key]
			: undefined;
		return held === undefined
			? []
			: [{ key, set, next: clearedValue(held, step) }];
	});
	const issues = given.flatMap(({ key, next }) =>
		next === undefined ? emptied(key, inputPathIn(step.from, key)) : [],
	);
	if (issues.length > 0) refuse(issues);
	for (const { set, next } of given) await set(next);
	return given.length > 0;
}
