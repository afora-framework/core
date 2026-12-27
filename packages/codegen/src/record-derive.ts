import { identityKeysOf, recordPlugin } from "./catalog";
import { maskedKeysOf } from "./encrypted";
import { cyclesOf, fieldsOfDecl, flagOf, typesIn } from "./graph";
import { sensitivePathIn } from "./jobs";
import type { Field } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { sensitiveKeysOf } from "./use-case";

type Path = readonly (string | number)[];

const stringsIn = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** The `derive` of a record or an entity spec: the well formed entries. */
export function deriveOf(
	spec: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(isObject(spec?.derive) ? spec.derive : {}).filter(
			(entry): entry is [string, string] => typeof entry[1] === "string",
		),
	);
}

/** `derive` in the canonical form: its keys in order, absent without any. */
export function canonicalDerive(spec: Readonly<Record<string, unknown>>): {
	readonly derive?: Record<string, string>;
} {
	const entries = Object.entries(deriveOf(spec));
	if (entries.length === 0) return {};
	return {
		derive: Object.fromEntries(
			entries.sort(([one], [other]) => (one < other ? -1 : 1)),
		),
	};
}

/** The keys an object of named keys holds, and those of them that are masked. */
interface Held {
	readonly fields: Readonly<Record<string, Field>>;
	/** Keys that are there without being a field: the identity, those of a plugin. */
	readonly others: readonly string[];
	readonly sensitive: readonly string[];
}

/** What `field` holds by name; `undefined` for a value, a list or a variant. */
export function heldBy(field: Field, scope: Scope): Held | undefined {
	if (field.list !== undefined) return undefined;
	if (field.kind === "inline") {
		return { fields: field.fields, others: [], sensitive: [] };
	}
	if (field.kind !== "type") return undefined;
	const decl = scope.decls.get(field.type);
	const fields = decl && fieldsOfDecl(decl);
	if (decl === undefined || fields === undefined) return undefined;
	const plugins = stringsIn(decl.spec.plugins).flatMap(
		(name) => recordPlugin(name)?.keys ?? [],
	);
	return {
		fields,
		others: [
			...(decl.kind === "entity" ? identityKeysOf(decl.spec) : []),
			...plugins,
		],
		sensitive: [...sensitiveKeysOf(decl, scope)],
	};
}

/** Checks the `derive` of the record or entity `decl`, as `recordOf` does. */
export function checkRecordDerive(
	decl: Decl,
	fields: Readonly<Record<string, Field>>,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { derive } = decl.spec;
	if (derive === undefined) return;
	const add = (
		at: Path,
		message: string,
		code = "invalid_derive",
		name?: { readonly name: string; readonly among: readonly string[] },
	): void => {
		issues.push(
			issue(
				[...path, "derive", ...at],
				code,
				message,
				...(name === undefined ? [] : [name]),
			),
		);
	};
	if (!isObject(derive)) {
		add(
			[],
			'"derive" is an object of the key each value is copied from: { "slug": "title" }.',
		);
		return;
	}
	const own = Object.keys(fields);
	const assigned = [
		...(decl.kind === "entity" ? identityKeysOf(decl.spec) : []),
		...own.filter((key) => fields[key]?.kind === "sequence"),
	];
	const declared = maskedKeysOf(decl.spec);
	const roots = new Map<string, string>();
	for (const [key, source] of Object.entries(derive)) {
		const unknown = (name: string): void =>
			add(
				[key],
				`"${name}" is not a field of "${decl.name}". Fields: ${own.join(", ") || "(none)"}.`,
				"unknown_field",
				{ name, among: own },
			);
		const made = (name: string): void =>
			add(
				[key],
				`"${name}" is made by the entity or its repository: "derive" neither fills it nor reads it.`,
			);
		if (assigned.includes(key)) {
			made(key);
			continue;
		}
		if (!Object.hasOwn(fields, key)) {
			unknown(key);
			continue;
		}
		if (typeof source !== "string") {
			add(
				[key],
				`"${key}" is derived from a key, by name ("title", or "address.city" inside an object). A function of the other keys is written in TypeScript, where the spec cannot follow it.`,
			);
			continue;
		}
		const segments = Object.hasOwn(fields, source)
			? [source]
			: source.split(".");
		const root = segments[0] as string;
		if (assigned.includes(root)) {
			made(root);
			continue;
		}
		if (!Object.hasOwn(fields, root)) {
			unknown(root);
			continue;
		}
		if (root === key) {
			add([key], `"${key}" is derived from itself.`);
			continue;
		}
		roots.set(key, root);

		let held: Held | undefined = { fields, others: [], sensitive: declared };
		let field: Field | undefined;
		let secret = false;
		let found = true;
		for (const [index, segment] of segments.entries()) {
			if (held === undefined) {
				add(
					[key],
					`"${source}" goes through "${segments.slice(0, index).join(".")}", which is not an object of named keys (a list and a variant are not).`,
				);
				found = false;
				break;
			}
			field = Object.hasOwn(held.fields, segment)
				? held.fields[segment]
				: undefined;
			if (field === undefined && !held.others.includes(segment)) {
				add(
					[key],
					`"${source}" is not a path of "${decl.name}": "${segment}" is not a key there.`,
					"unknown_field",
					{ name: segment, among: Object.keys(held.fields) },
				);
				found = false;
				break;
			}
			secret ||=
				held.sensitive.includes(segment) ||
				(field !== undefined && flagOf(field, "sensitive", scope));
			held = field && heldBy(field, scope);
		}
		if (!found) continue;
		const target = fields[key] as Field;
		if (declared.includes(key) || flagOf(target, "sensitive", scope)) continue;
		const same =
			field?.kind === "type" &&
			target.kind === "type" &&
			field.type === target.type &&
			field.list === undefined &&
			target.list === undefined &&
			!field.optional &&
			!target.optional;
		if (
			secret ||
			(field !== undefined &&
				!same &&
				sensitivePathIn({ [key]: field }, scope) !== undefined)
		) {
			add(
				[key],
				`"${source}" is sensitive and "${key}" is not, so its value would no longer be masked: list "${key}" in "sensitive" too.`,
			);
		}
	}
	for (const cycle of cyclesOf([...roots.keys()], (key) => {
		const root = roots.get(key);
		return root === undefined ? [] : [root];
	})) {
		add([cycle[0] as string], `"derive" has a cycle: ${cycle.join(" from ")}.`);
	}
}

/** Whether a value of the declaration `name` holds, at any depth, a record that derives a key. */
export function holdsDerived(
	name: string,
	scope: Scope,
	seen: Set<string> = new Set(),
): boolean {
	const decl = scope.decls.get(name);
	if (decl === undefined || seen.has(name)) return false;
	seen.add(name);
	if (Object.keys(deriveOf(decl.spec)).length > 0) return true;
	return typesIn(fieldsOfDecl(decl) ?? {}).some((type) =>
		holdsDerived(type, scope, seen),
	);
}

/** Why the key that holds the tenant cannot be one `entity` derives; `undefined` when it does not. */
export function derivedTenant(entity: Decl, key: string): string | undefined {
	return Object.hasOwn(deriveOf(entity.spec), key)
		? `"${key}" is derived from the other keys of "${entity.name}"; a tenant is the one of the context of the call.`
		: undefined;
}

/**
 * The `derive` of a record from its description. Throws what `refuse` makes
 * of a key that a function fills, which a spec cannot hold.
 */
export function describedDerive(
	derive:
		| Readonly<Record<string, string | { readonly kind: "opaque" }>>
		| undefined,
	refuse: (key: string) => Error,
): { readonly derive?: Record<string, string> } {
	if (derive === undefined) return {};
	return {
		derive: Object.fromEntries(
			Object.entries(derive).map(([key, source]) => {
				if (typeof source !== "string") throw refuse(key);
				return [key, source];
			}),
		),
	};
}
