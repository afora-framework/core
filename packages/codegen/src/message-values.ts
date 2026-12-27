import { flagOf } from "./graph";
import { isRequired } from "./jobs";
import type { Field } from "./model";
import type { Scope } from "./scope";
import { isObject } from "./spec/field";
import {
	expectedOf,
	inputFieldsOf,
	itemOf,
	misfitOf,
	nameOfType,
	objectOfTypes,
	type StepType,
	shapesOf,
	typeOfLiteral,
	typeOfName,
} from "./step-types";
import { isLiteralEscape, parseReference, sensitiveKeysOf } from "./use-case";

export type Path = readonly (string | number)[];
/** Tells what is wrong at a place of the options of the sink. */
export type Report = (at: Path, code: string, message: string) => void;
type Fields = Readonly<Record<string, Field>>;

/** Whether `value` is taken from the message. */
export const isTaken = (value: unknown): boolean =>
	typeof value === "string" && parseReference(value) !== undefined;

/** Whether `value` holds something the message does not give. */
export const holdsConstant = (value: unknown): boolean =>
	isLiteralEscape(value)
		? true
		: typeof value === "object" && value !== null
			? Object.values(value).some(holdsConstant)
			: value !== undefined && !isTaken(value);

/**
 * Checks the constants of a mapping by the fields they fill, at any depth, as
 * the application does when it is declared: one of a sensitive key, one of
 * another type, a key that is not there or is missing. What the spec does not
 * tell is left to the application.
 */
export function checkValues(
	what: "input" | "context",
	mapping: object,
	fields: Fields,
	{
		filled = [],
		needed = [],
	}: {
		/** The keys something else gives. */
		readonly filled?: readonly string[];
		/** The keys that must be there also when they are optional. */
		readonly needed?: readonly string[];
	},
	scope: Scope,
	report: Report,
): void {
	const checkFields = (
		value: object,
		held: Fields,
		sensitive: ReadonlySet<string>,
		at: Path,
		raw: boolean,
	): void => {
		const top = at.length === 1;
		for (const [key, one] of Object.entries(value)) {
			const field = Object.hasOwn(held, key) ? held[key] : undefined;
			if (field === undefined) {
				report(
					[...at, key],
					"unknown_key",
					`"${key}" is not a key of the ${what} of the operation.`,
				);
				continue;
			}
			const secret = sensitive.has(key) || flagOf(field, "sensitive", scope);
			if (secret && (raw || holdsConstant(one))) {
				report(
					[...at, key],
					"sensitive_message_value",
					`"${key}" is sensitive, and the spec would hold its value: take it from the message.`,
				);
			} else if (!secret) checkValue(field, one, [...at, key], raw);
		}
		const missing = Object.entries(held)
			.filter(
				([key, field]) =>
					!Object.hasOwn(value, key) &&
					(isRequired(field, scope) || (top && needed.includes(key))) &&
					!(top && filled.includes(key)),
			)
			.map(([key]) => `"${key}"`);
		if (missing.length > 0) {
			report(
				at,
				what === "input" ? "missing_message_input" : "missing_message_context",
				`The operation requires ${missing.join(", ")} in ${top ? `its ${what}` : `"${at.join(".")}"`}: set it to "$message.<path>", or to a constant.`,
			);
		}
	};
	/** `raw` inside of a `literal`, where a text that starts with `$` is one. */
	const checkValue = (
		type: StepType,
		value: unknown,
		at: Path,
		raw: boolean,
	): void => {
		if (!raw && isTaken(value)) return;
		if (!raw && isLiteralEscape(value)) {
			checkValue(
				type,
				(value as { literal: unknown }).literal,
				[...at, "literal"],
				true,
			);
			return;
		}
		if (type.kind === "variant" && !type.list) {
			if (!isObject(value)) return;
			const { [type.key]: tag, ...rest } = value;
			// Which one it is may only be known with the message.
			const target =
				typeof tag === "string" && Object.hasOwn(type.variants, tag)
					? type.variants[tag]
					: undefined;
			if (target === undefined) return;
			checkValue(
				"type" in target
					? typeOfName(target.type)
					: objectOfTypes(target.fields),
				rest,
				at,
				raw,
			);
			return;
		}
		const expected = expectedOf(type, scope);
		const [shape] = shapesOf(expected, scope) ?? [];
		if (shape === undefined) return;
		const wrong = () =>
			report(
				at,
				"type_mismatch",
				`The ${what} takes ${nameOfType(type)} here, and no message could be valid with this constant.`,
			);
		if (value === null) {
			if (expected.nullable !== true) wrong();
		} else if (Array.isArray(value)) {
			if (shape.kind !== "list") wrong();
			else {
				for (const [index, one] of value.entries()) {
					checkValue(itemOf(type), one, [...at, index], raw);
				}
			}
		} else if (isObject(value)) {
			if (shape.kind !== "object") wrong();
			else {
				checkFields(
					value,
					inputFieldsOf(shape),
					shape.decl === undefined
						? new Set()
						: sensitiveKeysOf(shape.decl, scope),
					at,
					raw,
				);
			}
		} else if (
			misfitOf(
				typeOfLiteral(value as string | number | boolean),
				expected,
				scope,
			) !== undefined
		) {
			wrong();
		}
	};
	checkFields(mapping, fields, new Set(), [what], false);
}
