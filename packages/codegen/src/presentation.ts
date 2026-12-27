/**
 * `presentation`: what a screen may know about an entity, a blueprint or a use
 * case. It is checked by the rules of the core, over the keys the spec gives.
 */
import {
	joinedPresentedKeys,
	type PresentedKey,
	type PresentedKeys,
	type PresentedKind,
	presentationIssuesOf,
	presentedKeysOf,
} from "@afora/core/experimental";
import {
	identityKeysOf,
	pluginNamed,
	recordPlugin,
	stdProperty,
} from "./catalog";
import { maskedKeysOf } from "./encrypted";
import { fieldsOfDecl, flagOf, rootOf } from "./graph";
import { type Field, parseFields, type VariantTarget } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { uniqueKeysOf } from "./unique-keys";
import { isGeneric } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Fields = Readonly<Record<string, Field>>;

const one: PresentedKey = { sensitive: false, shape: "one" };

const stringsIn = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** A key of a type: a Std property, or what a declaration holds. */
function typeKey(type: string, scope: Scope): PresentedKey {
	const decl = /^[A-Z]/.test(type) ? scope.decls.get(type) : undefined;
	if (decl?.kind === "entity") {
		return { ...one, keys: () => declKeys(decl, scope) };
	}
	if (decl?.kind === "blueprint" || decl?.kind === "record") {
		return {
			sensitive: false,
			shape: "other",
			keys: () => declKeys(decl, scope),
		};
	}
	if (decl !== undefined && decl.spec.file !== undefined) {
		return { sensitive: false, shape: "other" };
	}
	const root = rootOf(type, scope);
	if (root?.kind === "enum") {
		return { ...one, values: root.values.map(String) };
	}
	if (root?.kind !== "std") return one;
	const { name, sensitive, schemaType } = root.info;
	if (name === "json" || name === "file") {
		return { sensitive, shape: "other" };
	}
	return {
		sensitive,
		shape: "one",
		...(schemaType === "boolean" ? { values: ["true", "false"] } : {}),
		...(schemaType === "string" ? { text: true } : {}),
	};
}

function targetKeys(target: VariantTarget, scope: Scope): PresentedKeys {
	if ("fields" in target) return fieldKeys(target.fields, scope);
	const decl = scope.decls.get(target.type);
	return decl ? declKeys(decl, scope) : {};
}

function fieldKey(field: Field, scope: Scope): PresentedKey {
	const held = ((): PresentedKey => {
		switch (field.kind) {
			case "type": {
				const key = typeKey(field.type, scope);
				return field.masked || flagOf(field, "sensitive", scope)
					? { ...key, sensitive: true }
					: key;
			}
			case "enum":
				return { ...one, values: field.values.map(String) };
			case "file":
				return { sensitive: false, shape: "other" };
			case "inline":
				return {
					sensitive: false,
					shape: "other",
					keys: () => fieldKeys(field.fields, scope),
				};
			case "variant":
				return {
					sensitive: false,
					shape: "other",
					keys: () => {
						const tag: PresentedKeys = {
							[field.key]: { ...one, values: Object.keys(field.variants) },
						};
						return Object.values(field.variants).reduce<PresentedKeys>(
							(found, target) =>
								joinedPresentedKeys(found, targetKeys(target, scope)),
							tag,
						);
					},
				};
			default:
				return one;
		}
	})();
	return field.list ? { ...held, shape: "list" } : held;
}

const fieldKeys = (fields: Fields, scope: Scope): PresentedKeys =>
	Object.fromEntries(
		Object.entries(fields).map(([key, field]) => [key, fieldKey(field, scope)]),
	);

/** The keys of a blueprint, a record or an entity: its fields, identity and plugins. */
function declKeys(decl: Decl, scope: Scope): PresentedKeys {
	const keys: Record<string, PresentedKey> = {
		...fieldKeys(fieldsOfDecl(decl) ?? {}, scope),
	};
	if (decl.kind === "entity") {
		for (const key of identityKeysOf(decl.spec)) keys[key] ??= one;
		if (isObject(decl.spec.expires) && "after" in decl.spec.expires) {
			keys.expiresAt ??= one;
		}
	}
	for (const name of stringsIn(decl.spec.plugins)) {
		const info = recordPlugin(name);
		const properties = (
			pluginNamed(name)?.record as
				| { readonly blueprint: { readonly properties: never } }
				| undefined
		)?.blueprint.properties;
		if (info === undefined || properties === undefined) continue;
		const own = presentedKeysOf(properties, info.sensitive);
		for (const key of info.keys) keys[key] = own[key] ?? one;
	}
	for (const key of maskedKeysOf(decl.spec)) {
		const held = keys[key];
		if (held) keys[key] = { ...held, sensitive: true };
	}
	return keys;
}

/** The keys of the input of a use case the spec writes; `undefined` when it cannot be read. */
function inputKeys(input: unknown, scope: Scope): PresentedKeys | undefined {
	if (typeof input === "string") {
		const decl = scope.decls.get(input);
		return decl && declKeys(decl, scope);
	}
	const fields = isObject(input) && parseFields(input.fields, [], []);
	return fields ? fieldKeys(fields, scope) : undefined;
}

/**
 * Whether a repository of `entity` can filter by `key`: any of its keys,
 * unless each of them refuses a scan (`scans: "reject"`), where only a unique
 * key or one of an index or a parent is.
 */
function filterableOf(entity: Decl, scope: Scope): (key: string) => boolean {
	const repositories = [...scope.decls.values()].filter(
		(decl) => decl.kind === "repository" && decl.spec.entity === entity.name,
	);
	if (
		repositories.length === 0 ||
		repositories.some(({ spec }) => spec.scans !== "reject")
	) {
		return () => true;
	}
	const served = new Set<unknown>(uniqueKeysOf(entity, scope));
	for (const { spec } of repositories) {
		for (const index of Object.values(
			isObject(spec.indexes) ? spec.indexes : {},
		)) {
			if (!isObject(index)) continue;
			for (const key of stringsIn(index.where)) served.add(key);
			served.add(index.orderBy);
			served.add(index.startsWith);
		}
		if (isObject(spec.parents)) {
			for (const key of Object.keys(spec.parents)) served.add(key);
		}
	}
	return (key) => served.has(key);
}

/** A standard use case's input is made by its factory: only its name is said here. */
function checkGenericPresentation(
	presentation: unknown,
	path: readonly string[],
	issues: SpecIssue[],
): void {
	for (const key of Object.keys(isObject(presentation) ? presentation : {})) {
		if (key === "label") continue;
		issues.push(
			issue(
				[...path, key],
				"invalid_presentation",
				`"${key}" is not valid in a standard use case, whose input its factory makes. Valid keys: label.`,
			),
		);
	}
}

/** Checks the `presentation` of the entities, blueprints and use cases among `decls`. */
export function checkPresentations(
	decls: readonly Decl[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	for (const decl of decls) {
		const { presentation } = decl.spec;
		if (presentation === undefined) continue;
		const kind: PresentedKind | undefined =
			decl.kind === "entity" || decl.kind === "blueprint"
				? decl.kind
				: decl.kind === "useCase"
					? "useCase"
					: undefined;
		// Elsewhere the key is refused as unknown.
		if (kind === undefined) continue;
		const collection =
			kind === "entity"
				? "entities"
				: kind === "blueprint"
					? "blueprints"
					: "useCases";
		const path = [collection, decl.name, "presentation"];
		if (kind === "useCase" && isGeneric(decl.spec)) {
			checkGenericPresentation(presentation, path, issues);
		}
		const keys =
			kind !== "useCase"
				? declKeys(decl, scope)
				: isGeneric(decl.spec)
					? {}
					: inputKeys(decl.spec.input, scope);
		if (keys === undefined) continue;
		// What is no object is told as it is.
		const labelOnly =
			kind === "useCase" && isGeneric(decl.spec) && isObject(presentation);
		if (labelOnly && presentation.label === undefined) continue;
		const checked = labelOnly ? { label: presentation.label } : presentation;
		for (const problem of presentationIssuesOf(
			checked,
			keys,
			kind,
			kind === "entity" ? filterableOf(decl, scope) : undefined,
		)) {
			issues.push(
				issue(
					[...path, ...problem.path],
					problem.code,
					problem.message,
					problem.meant,
				),
			);
		}
	}
}

/** The `presentation` of a declaration as the canonical spec writes it. */
export function canonicalPresentation(declaration: object): {
	presentation?: Json;
} {
	const { presentation } = declaration as Json;
	return isObject(presentation)
		? { presentation: structuredClone(presentation) }
		: {};
}
