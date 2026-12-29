import type { IdWireType } from "./catalog";
import { clearableIn } from "./clearable";
import { type Decl, issue, type Scope } from "./scope";
import { checkSequence } from "./sequence";
import {
	boundsOf,
	isDeclarationName,
	isObject,
	parseShorthand,
} from "./spec/field";
import type {
	EnumValue,
	FileOptionsSpec,
	ListBounds,
	MoneyOptionsSpec,
	SequenceOptionsSpec,
	SpecIssue,
	WithOptions,
} from "./spec/types";

/** A field, parsed: shorthand and object forms alike. */
export type Field = {
	readonly optional: boolean;
	/** Present when the field is a list. */
	readonly list?: ListBounds;
	/** Present when an optional field takes `null` too. */
	readonly clearable?: true;
} & (
	| ({
			readonly kind: "type";
			readonly type: string;
			readonly with?: WithOptions;
			/** For the id of an entity a view gives: its type on the wire. No spec writes it. */
			readonly wire?: IdWireType;
			/** For a key a view gives masked. No spec writes it. */
			readonly masked?: true;
	  } & FieldEvolution)
	| ({
			readonly kind: "enum";
			readonly values: readonly EnumValue[];
			readonly name?: string;
			readonly default?: EnumValue;
	  } & FieldEvolution)
	| {
			readonly kind: "file";
			readonly types?: readonly string[];
			readonly maxBytes?: number;
			readonly name?: string;
	  }
	| ({ readonly kind: "money" } & MoneyOptionsSpec)
	| ({ readonly kind: "sequence" } & SequenceOptionsSpec)
	| {
			/** One value of \`of\` per language of the spec. */
			readonly kind: "localized";
			readonly of: Field;
	  }
	| {
			readonly kind: "inline";
			readonly fields: Readonly<Record<string, Field>>;
	  }
	| {
			readonly kind: "variant";
			readonly key: string;
			readonly variants: Readonly<Record<string, VariantTarget>>;
	  }
);

/** A variant of a variant field: a declaration by name, or a blueprint declared in place. */
export type VariantTarget =
	| { readonly type: string }
	| { readonly fields: Readonly<Record<string, Field>> };

/** What a stored row lacking the key gets, and the key that held it before. */
interface FieldEvolution {
	readonly fill?: unknown;
	readonly renamedFrom?: string;
}

const MODIFIERS = ["optional", "list", "clearable"];
const EVOLUTION = ["fill", "renamedFrom"];

/** `fill` and `renamedFrom` of a field object, checked; `undefined` when invalid. */
function evolutionOf(
	value: Record<string, unknown>,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): FieldEvolution | undefined {
	const { fill, renamedFrom } = value;
	if (fill === undefined && renamedFrom === undefined) return {};
	let ok = true;
	if (value.list !== undefined && value.list !== false) {
		issues.push(
			issue(
				path,
				"invalid_field",
				'"fill" and "renamedFrom" do not apply to a list field.',
			),
		);
		ok = false;
	}
	if (fill === null) {
		issues.push(
			issue([...path, "fill"], "invalid_field", '"fill" cannot be null.'),
		);
		ok = false;
	}
	if (
		renamedFrom !== undefined &&
		(typeof renamedFrom !== "string" ||
			!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(renamedFrom))
	) {
		issues.push(
			issue(
				[...path, "renamedFrom"],
				"invalid_field",
				'"renamedFrom" must be the key the value had before, an identifier.',
			),
		);
		ok = false;
	}
	if (!ok) return undefined;
	return {
		...(fill === undefined ? {} : { fill }),
		...(renamedFrom === undefined
			? {}
			: { renamedFrom: renamedFrom as string }),
	};
}

function checkKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	path: readonly (string | number)[],
	issues: SpecIssue[],
): void {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a valid key here. Valid keys: ${allowed.join(", ")}.`,
					{ name: key, among: allowed },
				),
			);
		}
	}
}

/** Checks the bounds of a list modifier; `undefined` for no list or an invalid one. */
function listOf(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): ListBounds | undefined {
	if (value === undefined || value === false) return undefined;
	const bounds = boundsOf(value);
	if (!bounds) {
		issues.push(
			issue(
				path,
				"invalid_list",
				'"list" must be true or an object { minItems?, maxItems? }.',
			),
		);
		return undefined;
	}
	const { minItems, maxItems } = bounds as Record<string, unknown>;
	for (const [key, bound] of [
		["minItems", minItems],
		["maxItems", maxItems],
	] as const) {
		if (
			bound !== undefined &&
			(typeof bound !== "number" || !Number.isInteger(bound) || bound < 0)
		) {
			issues.push(
				issue(
					[...path, key],
					"invalid_list",
					`"${key}" must be a non-negative integer.`,
				),
			);
		}
	}
	for (const key of Object.keys(bounds)) {
		if (key !== "minItems" && key !== "maxItems") {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a list option. Valid: minItems, maxItems.`,
				),
			);
		}
	}
	if (
		typeof minItems === "number" &&
		typeof maxItems === "number" &&
		minItems > maxItems
	) {
		issues.push(
			issue(
				path,
				"invalid_list",
				'"minItems" cannot be greater than "maxItems".',
			),
		);
	}
	return {
		...(typeof minItems === "number" ? { minItems } : {}),
		...(typeof maxItems === "number" ? { maxItems } : {}),
	};
}

/** Checks the values of an enum. */
export function checkEnum(
	value: Record<string, unknown>,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): boolean {
	const { enum: values, name } = value;
	let ok = true;
	if (
		!Array.isArray(values) ||
		values.length === 0 ||
		!values.every(
			(item) => typeof item === "string" || typeof item === "number",
		)
	) {
		issues.push(
			issue(
				[...path, "enum"],
				"invalid_enum",
				'"enum" must be a non-empty array of strings or numbers.',
			),
		);
		return false;
	}
	if (new Set(values).size !== values.length) {
		issues.push(
			issue([...path, "enum"], "invalid_enum", "Enum values must be unique."),
		);
		ok = false;
	}
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		issues.push(
			issue(
				[...path, "name"],
				"invalid_enum",
				'"name" must be a non-empty string.',
			),
		);
		ok = false;
	}
	if (
		value.default !== undefined &&
		!(values as unknown[]).includes(value.default)
	) {
		issues.push(
			issue(
				[...path, "default"],
				"invalid_enum",
				'"default" must be one of the enum values.',
			),
		);
		ok = false;
	}
	return ok;
}

/** The options of a file (`{ "types": [...], "maxBytes": n }`), checked; `undefined` when invalid. */
export function checkFile(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): FileOptionsSpec | undefined {
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_file",
				'"file" is an object: { "types": ["image/png"], "maxBytes": 5000000 }, or {} for any file.',
			),
		);
		return undefined;
	}
	const before = issues.length;
	checkKeys(value, ["types", "maxBytes", "name"], path, issues);
	const { types, maxBytes, name } = value;
	if (
		types !== undefined &&
		(!Array.isArray(types) ||
			types.length === 0 ||
			!types.every(
				(type) => typeof type === "string" && /^[^\s/]+\/[^\s/]+$/.test(type),
			))
	) {
		issues.push(
			issue(
				[...path, "types"],
				"invalid_file",
				'"types" must be a non-empty list of media types, as "image/png" or "image/*".',
			),
		);
	}
	if (
		maxBytes !== undefined &&
		(typeof maxBytes !== "number" ||
			!Number.isInteger(maxBytes) ||
			maxBytes < 0)
	) {
		issues.push(
			issue(
				[...path, "maxBytes"],
				"invalid_file",
				'"maxBytes" must be a whole number of bytes, 0 or more.',
			),
		);
	}
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		issues.push(
			issue(
				[...path, "name"],
				"invalid_file",
				'"name" must be a non-empty string.',
			),
		);
	}
	if (issues.length > before) return undefined;
	return {
		...(types === undefined ? {} : { types: [...(types as string[])] }),
		...(maxBytes === undefined ? {} : { maxBytes: maxBytes as number }),
		...(name === undefined ? {} : { name: name as string }),
	};
}

/** An ISO 4217 code, checked by its form, as `moneyOf` checks it. */
const CURRENCY = /^[A-Z]{3}$/;

/**
 * The options of an amount of money (`{ "currency": "BRL", "min": 0 }`),
 * checked as `moneyOf` checks them; `undefined` when invalid.
 */
export function checkMoney(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): MoneyOptionsSpec | undefined {
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_money",
				'"money" is an object: { "currency": "BRL" } for one currency, { "currency": ["BRL", "USD"] } for an amount that carries one of them, or {} for any currency.',
			),
		);
		return undefined;
	}
	const before = issues.length;
	checkKeys(
		value,
		["currency", "min", "max", "nonNegative", "name"],
		path,
		issues,
	);
	const { currency, min, max, nonNegative, name } = value;
	const isCode = (code: unknown) =>
		typeof code === "string" && CURRENCY.test(code);
	if (
		currency !== undefined &&
		!isCode(currency) &&
		(!Array.isArray(currency) ||
			currency.length === 0 ||
			!currency.every(isCode) ||
			new Set(currency).size !== currency.length)
	) {
		issues.push(
			issue(
				[...path, "currency"],
				"invalid_money",
				'"currency" must be an ISO 4217 code of three upper-case letters ("BRL"), or a non-empty list of different codes.',
			),
		);
	}
	for (const [key, bound] of [
		["min", min],
		["max", max],
	] as const) {
		if (
			bound !== undefined &&
			(typeof bound !== "number" || !Number.isSafeInteger(bound))
		) {
			issues.push(
				issue(
					[...path, key],
					"invalid_money",
					`"${key}" must be an integer of minor units.`,
				),
			);
		}
	}
	if (nonNegative !== undefined && typeof nonNegative !== "boolean") {
		issues.push(
			issue(
				[...path, "nonNegative"],
				"invalid_money",
				'"nonNegative" must be a boolean.',
			),
		);
	}
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		issues.push(
			issue(
				[...path, "name"],
				"invalid_money",
				'"name" must be a non-empty string.',
			),
		);
	}
	if (issues.length > before) return undefined;
	const lowest = Math.max(
		(min as number | undefined) ?? -Number.MAX_SAFE_INTEGER,
		nonNegative === true ? 0 : -Number.MAX_SAFE_INTEGER,
	);
	if (lowest > ((max as number | undefined) ?? Number.MAX_SAFE_INTEGER)) {
		issues.push(
			issue(
				path,
				"invalid_money",
				'No amount is accepted: "min" (or 0, with "nonNegative") is greater than "max".',
			),
		);
		return undefined;
	}
	return {
		...(currency === undefined
			? {}
			: {
					currency:
						typeof currency === "string"
							? currency
							: [...(currency as string[])],
				}),
		...(min === undefined ? {} : { min: min as number }),
		...(max === undefined ? {} : { max: max as number }),
		...(nonNegative === true ? { nonNegative: true } : {}),
		...(name === undefined ? {} : { name: name as string }),
	};
}

/**
 * A field of a spec, parsed. Reports to `issues` what is malformed and gives
 * `undefined` when it cannot be used.
 */
export function parseField(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): Field | undefined {
	if (typeof value === "string") {
		const parsed = parseShorthand(value);
		if (!parsed) {
			issues.push(
				issue(
					path,
					"invalid_field",
					`"${value}" is not a field. Use a type name with optional "[]" and "?", e.g. "email", "Age?", "string[]", "User[]?".`,
				),
			);
			return undefined;
		}
		return {
			kind: "type",
			type: parsed.type,
			optional: parsed.optional,
			...(parsed.list ? { list: {} } : {}),
		};
	}
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_field",
				'A field is a string ("email", "Age?", "User[]") or an object ({ "type": ... }, { "enum": [...] }, { "file": {...} }, { "money": {...} }, { "sequence": {...} }, { "fields": {...} }, { "variant": {...} } or { "localized": "text" }).',
			),
		);
		return undefined;
	}
	if ("opaque" in value || "ref" in value || "import" in value) {
		issues.push(
			issue(
				path,
				"invalid_field",
				'An opaque property is declared under "properties" ({ "opaque": true, "import": "..." }) and used by name.',
			),
		);
		return undefined;
	}
	if ("image" in value) {
		issues.push(
			issue(
				path,
				"invalid_field",
				"An image field (imageOf of @afora/storage/images) is declared in TypeScript: an afora.json cannot say it yet. Keep the entity in TypeScript.",
			),
		);
		return undefined;
	}
	const forms = [
		"type",
		"enum",
		"file",
		"money",
		"sequence",
		"fields",
		"variant",
		"localized",
	].filter((key) => key in value);
	if (forms.length !== 1) {
		issues.push(
			issue(
				path,
				"invalid_field",
				'A field object has exactly one of "type", "enum", "file", "money", "sequence", "fields", "variant" or "localized".',
			),
		);
		return undefined;
	}
	const modifiers = ():
		| Pick<Field, "optional" | "list" | "clearable">
		| undefined => {
		if (value.optional !== undefined && typeof value.optional !== "boolean") {
			issues.push(
				issue(
					[...path, "optional"],
					"invalid_field",
					'"optional" must be a boolean.',
				),
			);
			return undefined;
		}
		const before = issues.length;
		const list = listOf(value.list, [...path, "list"], issues);
		const clearable = clearableIn(value, path, issues);
		if (issues.length > before) return undefined;
		return {
			optional: value.optional === true || clearable,
			...(list ? { list } : {}),
			...(clearable ? { clearable } : {}),
		};
	};
	if (forms[0] === "type") {
		checkKeys(
			value,
			["type", "with", ...MODIFIERS, ...EVOLUTION],
			path,
			issues,
		);
		if (
			typeof value.type !== "string" ||
			!parseShorthand(value.type) ||
			parseShorthand(value.type)?.list ||
			parseShorthand(value.type)?.optional
		) {
			issues.push(
				issue(
					[...path, "type"],
					"invalid_field",
					'"type" must be the name of a Std property or a declaration (use "optional" and "list" instead of "?" and "[]").',
				),
			);
			return undefined;
		}
		if (value.with !== undefined && !isObject(value.with)) {
			issues.push(
				issue(
					[...path, "with"],
					"invalid_with",
					'"with" must be an object of options.',
				),
			);
			return undefined;
		}
		const mods = modifiers();
		const evolution = evolutionOf(value, path, issues);
		if (!mods || !evolution) return undefined;
		return {
			kind: "type",
			type: value.type,
			...(value.with ? { with: value.with as WithOptions } : {}),
			...evolution,
			...mods,
		};
	}
	if (forms[0] === "enum") {
		checkKeys(
			value,
			["enum", "name", "default", ...MODIFIERS, ...EVOLUTION],
			path,
			issues,
		);
		const before = issues.length;
		if (!checkEnum(value, path, issues) || issues.length > before)
			return undefined;
		const mods = modifiers();
		const evolution = evolutionOf(value, path, issues);
		if (!mods || !evolution) return undefined;
		if (
			evolution.fill !== undefined &&
			!(value.enum as unknown[]).includes(evolution.fill)
		) {
			issues.push(
				issue(
					[...path, "fill"],
					"invalid_enum",
					'"fill" must be one of the enum values.',
				),
			);
			return undefined;
		}
		return {
			kind: "enum",
			values: value.enum as EnumValue[],
			...(value.name === undefined ? {} : { name: value.name as string }),
			...(value.default === undefined
				? {}
				: { default: value.default as EnumValue }),
			...evolution,
			...mods,
		};
	}
	if (forms[0] === "file") {
		checkKeys(value, ["file", ...MODIFIERS], path, issues);
		const file = checkFile(value.file, [...path, "file"], issues);
		const mods = modifiers();
		if (!file || !mods) return undefined;
		return { kind: "file", ...file, ...mods };
	}
	if (forms[0] === "money") {
		checkKeys(value, ["money", ...MODIFIERS], path, issues);
		const money = checkMoney(value.money, [...path, "money"], issues);
		const mods = modifiers();
		if (!money || !mods) return undefined;
		return { kind: "money", ...money, ...mods };
	}
	if (forms[0] === "sequence") {
		// It is always there once created, and one number: no modifiers.
		checkKeys(value, ["sequence"], path, issues);
		const sequence = checkSequence(
			value.sequence,
			[...path, "sequence"],
			issues,
		);
		return sequence && { kind: "sequence", ...sequence, optional: false };
	}
	if (forms[0] === "variant") {
		checkKeys(value, ["variant", ...MODIFIERS], path, issues);
		const variant = parseVariant(value.variant, [...path, "variant"], issues);
		const mods = modifiers();
		if (!variant || !mods) return undefined;
		return { kind: "variant", ...variant, ...mods };
	}
	if (forms[0] === "localized") {
		checkKeys(value, ["localized", "optional", "list"], path, issues);
		const of = parseField(value.localized, [...path, "localized"], issues);
		const mods = modifiers();
		if (!of || !mods) return undefined;
		if (
			of.optional ||
			of.list ||
			of.clearable ||
			!["type", "enum", "money"].includes(of.kind)
		) {
			issues.push(
				issue(
					[...path, "localized"],
					"invalid_field",
					'"localized" takes one value per language: a type, an "enum" or "money", neither optional nor a list. Put "optional" beside "localized".',
				),
			);
			return undefined;
		}
		return { kind: "localized", of, ...mods };
	}
	checkKeys(value, ["fields", ...MODIFIERS], path, issues);
	const fields = parseFields(value.fields, [...path, "fields"], issues);
	const mods = modifiers();
	if (!fields || !mods) return undefined;
	return { kind: "inline", fields, ...mods };
}

/** The `variant` of a variant field, parsed: its key and its variants. */
function parseVariant(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): { key: string; variants: Record<string, VariantTarget> } | undefined {
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_variant",
				'"variant" must be an object { "key": "type", "of": { "click": "Click" } }.',
			),
		);
		return undefined;
	}
	checkKeys(value, ["key", "of"], path, issues);
	let ok = true;
	if (typeof value.key !== "string" || value.key === "") {
		issues.push(
			issue(
				[...path, "key"],
				"invalid_variant",
				'"key" must be a string that is not empty: the key whose value names the variant.',
			),
		);
		ok = false;
	}
	if (!isObject(value.of) || Object.keys(value.of).length === 0) {
		issues.push(
			issue(
				[...path, "of"],
				"invalid_variant",
				'"of" must be an object with at least one variant, by the value the key has for it: { "click": "Click" }.',
			),
		);
		return undefined;
	}
	const variants: Record<string, VariantTarget> = {};
	for (const [tag, target] of Object.entries(value.of)) {
		const here = [...path, "of", tag];
		if (typeof target === "string") {
			if (isDeclarationName(target)) variants[tag] = { type: target };
			else {
				issues.push(
					issue(
						here,
						"invalid_variant",
						`"${target}" is not the name of a declaration. A variant is a declared blueprint, record or entity (PascalCase), or a blueprint declared in place ({ "fields": {...} }).`,
					),
				);
				ok = false;
			}
			continue;
		}
		if (isObject(target) && "fields" in target) {
			checkKeys(target, ["fields"], here, issues);
			const fields = parseFields(target.fields, [...here, "fields"], issues);
			if (fields) variants[tag] = { fields };
			else ok = false;
			continue;
		}
		issues.push(
			issue(
				here,
				"invalid_variant",
				'A variant is the name of a declared blueprint, record or entity, or a blueprint declared in place ({ "fields": {...} }).',
			),
		);
		ok = false;
	}
	return ok ? { key: value.key as string, variants } : undefined;
}

/** The fields of a blueprint, record, entity or environment, parsed. */
export function parseFields(
	value: unknown,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): Record<string, Field> | undefined {
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_fields",
				'"fields" must be an object of fields by key.',
			),
		);
		return undefined;
	}
	const fields: Record<string, Field> = {};
	let ok = true;
	for (const [key, field] of Object.entries(value)) {
		const parsed = parseField(field, [...path, key], issues);
		// Defined, not assigned: a key "__proto__" stays a key of its own for
		// `validateSpec` to refuse, instead of setting the prototype.
		if (parsed) {
			Object.defineProperty(fields, key, {
				value: parsed,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		} else ok = false;
	}
	return ok ? fields : undefined;
}

/** What a type name stands for. */
export type Target =
	| { readonly kind: "std"; readonly name: string }
	| { readonly kind: "decl"; readonly decl: Decl };

export function targetOf(type: string, scope: Scope): Target | undefined {
	if (/^[a-z]/.test(type)) return { kind: "std", name: type };
	const decl = scope.decls.get(type);
	return decl ? { kind: "decl", decl } : undefined;
}

/** Whether `field` holds one scalar: not a list, an inline object, a variant, or a blueprint, record or entity. */
export function isScalarField(field: Field, scope: Scope): boolean {
	if (
		field.list ||
		field.kind === "inline" ||
		field.kind === "localized" ||
		field.kind === "variant" ||
		(field.kind === "money" && typeof field.currency !== "string")
	)
		return false;
	if (field.kind !== "type" || !/^[A-Z]/.test(field.type)) return true;
	const decl = scope.decls.get(field.type);
	return (
		decl === undefined ||
		(decl.kind !== "blueprint" &&
			decl.kind !== "record" &&
			decl.kind !== "entity")
	);
}
