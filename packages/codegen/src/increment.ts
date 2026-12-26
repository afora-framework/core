import { numericPluginChangeKeys } from "./catalog";
import { encryptedKeysOf } from "./encrypted";
import { fieldsOfDecl, rootOf } from "./graph";
import type { Field } from "./model";
import type { Decl, issue, Scope } from "./scope";
import { sequenceKeysOf } from "./sequence";
import { isObject } from "./spec/field";
import { entityKeysOf, isComputedValue, isLiteralEscape } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Fail = (
	code: string,
	message: string,
	key?: string | readonly string[],
	meant?: Parameters<typeof issue>[3],
) => void;

/** What `increment` reads of a number: whether it is an integer, and what it is a multiple of. */
interface NumberKey {
	readonly integer: boolean;
	readonly multiples: readonly number[];
}

/** The number `field` holds (not a list), following the declared properties to the Std one. */
function numberOf(
	field: Field | undefined,
	scope: Scope,
): NumberKey | undefined {
	if (field?.kind !== "type" || field.list) return undefined;
	const root = rootOf(field.type, scope);
	if (root?.kind !== "std") return undefined;
	const { schemaType } = root.info;
	if (schemaType !== "number" && schemaType !== "integer") return undefined;
	const options: unknown[] = [field.with];
	let decl = scope.decls.get(field.type);
	while (decl?.kind === "property") {
		options.push(decl.spec.with);
		decl = scope.decls.get(String(decl.spec.base));
	}
	return {
		integer: schemaType === "integer",
		multiples: options.flatMap((given) =>
			isObject(given) && typeof given.multipleOf === "number"
				? [given.multipleOf]
				: [],
		),
	};
}

/** The keys of the `change` list of `decl` that hold a number (not a list), which `increment` takes, each with what it holds. */
function numberKeysOf(decl: Decl, scope: Scope): Map<string, NumberKey> {
	const fields = fieldsOfDecl(decl) ?? {};
	const change = Array.isArray(decl.spec.change) ? decl.spec.change : [];
	const found = new Map<string, NumberKey>();
	for (const key of change) {
		if (typeof key !== "string") continue;
		const number = numberOf(fields[key], scope);
		if (number !== undefined) found.set(key, number);
	}
	// A plugin's numeric change keys count too (the `generation` of `session`).
	const plugins = Array.isArray(decl.spec.plugins) ? decl.spec.plugins : [];
	for (const name of plugins) {
		if (typeof name !== "string") continue;
		for (const { key, integer } of numericPluginChangeKeys(name)) {
			found.set(key, { integer, multiples: [] });
		}
	}
	// The store adds to a number, and cannot read an encrypted one.
	for (const key of encryptedKeysOf(decl.spec)) found.delete(key);
	return found;
}

/** The names of the keys `increment` takes of `decl`. */
export const numericChangeKeysOf = (decl: Decl, scope: Scope): string[] => [
	...numberKeysOf(decl, scope).keys(),
];

/** Why `delta` cannot be added to `number`, if it cannot, as the core tells it. */
function deltaIssueOf(number: NumberKey, delta: number): string | undefined {
	if (number.integer && !Number.isInteger(delta)) return "Expected an integer.";
	const missed = number.multiples.find(
		(multiple) => Number.isInteger(multiple) && delta % multiple !== 0,
	);
	return missed === undefined ? undefined : `Expected a multiple of ${missed}.`;
}

const isReference = (value: unknown): boolean =>
	typeof value === "string" && value.startsWith("$");

/** Checks what a step adds to number keys of `entity`, when it is known. */
export function checkIncrementBy(
	by: unknown,
	entity: Decl | undefined,
	scope: Scope,
	fail: Fail,
	checkValue: (value: unknown, key: string) => void,
	kind = "increment",
): void {
	if (!isObject(by) || isComputedValue(by) || Object.keys(by).length === 0) {
		fail("invalid_step", `${kind}.by must map keys to numbers.`, "by");
	} else {
		const keys = entity === undefined ? undefined : numberKeysOf(entity, scope);
		for (const [key, delta] of Object.entries(by)) {
			const number = keys?.get(key);
			if (entity !== undefined && keys !== undefined && number === undefined) {
				fail(
					"invalid_change_key",
					`"${key}" is not a number in the change list of ${entity.name}.`,
					["by", key],
					{ name: key, among: [...keys.keys()] },
				);
			}
			if (
				!Number.isFinite(delta) &&
				!isReference(delta) &&
				!isComputedValue(delta)
			) {
				fail(
					"invalid_step",
					`${kind}.by takes a number, or a reference to one, for each key.`,
					["by", key],
				);
			}
			// Its sums are stored without being read, so each must be a value of the key.
			const fraction =
				kind === "incrementMany"
					? number?.multiples.find((multiple) => !Number.isInteger(multiple))
					: undefined;
			if (fraction !== undefined) {
				fail(
					"invalid_change_key",
					`"${key}" is a multiple of ${fraction}, which a sum of fractions may miss: write each entity.`,
					["by", key],
				);
				continue;
			}
			const reason =
				number !== undefined && Number.isFinite(delta)
					? deltaIssueOf(number, delta as number)
					: undefined;
			if (reason !== undefined) {
				fail(
					"invalid_step",
					`${kind}.by cannot add ${delta} to "${key}": ${reason}`,
					["by", key],
				);
			}
		}
		checkValue(by, "by");
	}
}

/** Checks the `id`, `by` and `create` of an `increment` step on `repository`, when it is known; `checkValue` follows the references they hold. */
export function checkIncrement(
	step: Json,
	repository: Decl | undefined,
	scope: Scope,
	fail: Fail,
	checkValue: (value: unknown, key: string) => void,
): void {
	const { id, by, create } = step;
	const held =
		typeof repository?.spec.entity === "string"
			? scope.decls.get(repository.spec.entity)
			: undefined;
	const entity = held?.kind === "entity" ? held : undefined;
	checkValue(id, "id");
	checkIncrementBy(by, entity, scope, fail, checkValue);
	if (create === undefined) return;
	checkCreate(create, entity, fail);
	checkValue(create, "create");
}

/** Checks what an `increment` creates in the repository of `entity`, as the repository would when it runs. */
function checkCreate(
	create: unknown,
	entity: Decl | undefined,
	fail: Fail,
): void {
	const refused =
		entity?.spec.id === "serial"
			? "whose ids the database assigns"
			: entity !== undefined && sequenceKeysOf(entity).length > 0
				? "whose sequence only create numbers"
				: undefined;
	if (refused !== undefined) {
		fail(
			"invalid_step",
			`increment.create cannot create ${entity?.name}, ${refused}: take "create" out, and store the entity with a create step.`,
			"create",
		);
	}
	if (isReference(create)) return;
	const values =
		isObject(create) && isLiteralEscape(create) ? create.literal : create;
	if (!isObject(values) || isComputedValue(create)) {
		fail(
			"invalid_step",
			"increment.create must be a mapping or a reference.",
			"create",
		);
		return;
	}
	if (entity === undefined) return;
	const keys = entityKeysOf(entity);
	for (const key of Object.keys(values)) {
		if (keys.includes(key)) continue;
		fail(
			"unknown_key",
			`"${key}" is not a key of ${entity.name}.`,
			create === values ? ["create", key] : ["create", "literal", key],
			{ name: key, among: keys },
		);
	}
}
