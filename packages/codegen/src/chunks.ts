/**
 * The chunks of a spec, for the retrieval of `@afora/rag`: the entry
 * `@afora/codegen/chunks`, apart from the rest so that only who imports it
 * needs `@afora/rag`. No Node API.
 */

import {
	type Chunk,
	chunksOf,
	type ProjectDescription,
} from "@afora/rag/experimental";
import { catalog } from "./catalog";
import { type Field, parseFields } from "./model";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec } from "./spec/types";
import { type SpecNode, specGraphOf } from "./spec-graph";

type Json = Readonly<Record<string, unknown>>;

const object = (value: unknown): Json => (isObject(value) ? value : {});

const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const mapped = <Value>(
	entries: unknown,
	map: (value: unknown) => Value,
): Record<string, Value> =>
	Object.fromEntries(
		Object.entries(object(entries)).map(([key, value]) => [key, map(value)]),
	);

const sensitiveStd = (name: string): boolean =>
	catalog().properties.some(
		(entry) => entry.name === name && entry.sensitive === true,
	);

/** The key `describe()` has for a reference to a declaration of a kind. */
const FIELD_KIND: Readonly<Record<string, string>> = {
	property: "property",
	blueprint: "blueprint",
	record: "record",
	entity: "entity",
};

/** A field of the spec as `describe()` says one. */
function fieldOf(field: Field, nodes: ReadonlyMap<string, SpecNode>): object {
	const { optional, clearable, list } = field;
	const one = (): Json => {
		switch (field.kind) {
			case "type": {
				const kind = FIELD_KIND[nodes.get(field.type)?.kind ?? ""];
				return kind
					? { kind, ref: field.type }
					: {
							kind: "property",
							name: field.type,
							sensitive: sensitiveStd(field.type),
						};
			}
			case "enum":
				return {
					kind: "property",
					name: field.name ?? "enum",
					schema: { enum: field.values },
				};
			case "inline":
				return { kind: "blueprint", fields: fieldsOf(field.fields, nodes) };
			case "variant":
				return {
					kind: "variant",
					key: field.key,
					variants: mapped(field.variants, (target) => {
						const { type, fields } = target as {
							type?: string;
							fields?: Record<string, Field>;
						};
						return type
							? { kind: "blueprint", ref: type }
							: { kind: "blueprint", fields: fieldsOf(fields ?? {}, nodes) };
					}),
				};
			default:
				return { kind: "property", name: field.kind };
		}
	};
	const flags = {
		optional,
		...(clearable ? { clearable } : {}),
	};
	return list
		? { kind: "list", item: { ...one(), optional: false }, ...list, ...flags }
		: { ...one(), ...flags };
}

const fieldsOf = (
	fields: Readonly<Record<string, Field>>,
	nodes: ReadonlyMap<string, SpecNode>,
): Record<string, object> =>
	Object.fromEntries(
		Object.entries(fields).map(([key, field]) => [key, fieldOf(field, nodes)]),
	);

/** The fields of a `fields` object as written. */
const writtenFields = (
	fields: unknown,
	nodes: ReadonlyMap<string, SpecNode>,
): Record<string, object> =>
	fieldsOf(parseFields(fields ?? {}, [], []) ?? {}, nodes);

/** What a section of a use case or command gives: its blueprint, or its fields. */
function sectionOf(
	section: unknown,
	nodes: ReadonlyMap<string, SpecNode>,
): { ref?: string; fields?: Record<string, object> } {
	if (typeof section === "string" && nodes.has(section)) {
		return { ref: section };
	}
	const written = object(section).fields;
	if (written !== undefined) return { fields: writtenFields(written, nodes) };
	// a response that is one field: `"Article[]"`
	return section === undefined
		? {}
		: { fields: writtenFields({ value: section }, nodes) };
}

const sections = (
	spec: Json,
	names: readonly string[],
	nodes: ReadonlyMap<string, SpecNode>,
) => {
	const refs: Record<string, string> = {};
	const given: Record<string, object> = {};
	for (const name of names) {
		const { ref, fields } = sectionOf(spec[name], nodes);
		if (ref) refs[name] = ref;
		if (fields) given[name] = fields;
	}
	return { ...given, refs };
};

const DEPENDENCY_KIND: Readonly<Record<string, string>> = {
	useCase: "use-case",
	repository: "repository",
	environment: "environment",
	service: "service",
	job: "job",
};

const plainName = (id: string): string => id.slice(id.indexOf(".") + 1);

function useCaseOf(
	node: SpecNode,
	spec: Json,
	nodes: ReadonlyMap<string, SpecNode>,
): object {
	const referred = node.references.flatMap((id) => nodes.get(id) ?? []);
	const declared = object(spec.dependencies);
	const dependencies: Record<string, object> = {};
	const named = new Set<string>();
	for (const [key, ref] of Object.entries(declared)) {
		if (typeof ref !== "string") continue;
		const target = nodes.get(ref) ?? nodes.get(`services.${ref}`);
		named.add(ref);
		dependencies[key] = {
			kind: DEPENDENCY_KIND[target?.kind ?? ""] ?? "dependency",
			ref,
		};
	}
	// what a standard use case takes from its options
	for (const target of referred) {
		const kind = DEPENDENCY_KIND[target.kind];
		const name = plainName(target.id);
		if (kind && !named.has(name)) dependencies[name] = { kind, ref: name };
	}
	const errors = [
		...new Set([
			...strings(spec.errors),
			...referred
				.filter((n) => n.kind === "exception")
				.map((n) => n.id)
				.sort(),
		]),
	].map((name) =>
		nodes.has(name) ? { kind: "exception", ref: name } : { kind: "core", name },
	);
	return {
		...spec,
		...sections(spec, ["input", "response", "context"], nodes),
		dependencies,
		errors,
		implementation: spec.implementation,
		generic:
			typeof spec.generic === "string"
				? {
						name: spec.generic,
						repository: spec.repository,
						options: spec.options,
					}
				: undefined,
	};
}

function propertyOf(spec: Json): object {
	const base = typeof spec.base === "string" ? spec.base : undefined;
	const rules = object(spec.with);
	return {
		name: base ?? ["file", "money", "opaque"].find((key) => key in spec),
		optional: spec.optional === true,
		sensitive: rules.sensitive === true || sensitiveStd(base ?? ""),
		unique: rules.unique === true,
		schema: Array.isArray(spec.enum) ? { enum: spec.enum } : rules,
		...(base ? { lineage: { base: { ref: base } } } : {}),
	};
}

/** The description `chunksOf` reads, from the complete spec. */
function descriptionOf(
	nodes: ReadonlyMap<string, SpecNode>,
): ProjectDescription {
	const sections_: Record<string, Record<string, object>> = {};
	const put = (section: string, name: string, value: object) => {
		sections_[section] ??= {};
		(sections_[section] as Record<string, object>)[name] = value;
	};
	for (const node of nodes.values()) {
		const spec = object(node.value);
		const name = node.id;
		switch (node.kind) {
			case "property":
				put("properties", name, propertyOf(spec));
				break;
			case "blueprint":
				put(
					"blueprints",
					name,
					typeof spec.of === "string"
						? { view: { of: spec.of } }
						: { fields: writtenFields(spec.fields, nodes) },
				);
				break;
			case "record":
			case "entity":
				put(node.kind === "record" ? "records" : "entities", name, {
					...spec,
					fields: writtenFields(spec.fields, nodes),
					options: {
						sensitive: spec.sensitive,
						unique: spec.unique,
						change: spec.change,
					},
					formulas: (Array.isArray(spec.formulas) ? spec.formulas : []).map(
						(entry) => ({
							name: typeof entry === "string" ? entry : object(entry).use,
						}),
					),
				});
				break;
			case "repository":
				put("repositories", name, spec);
				break;
			case "useCase":
				put("useCases", name, useCaseOf(node, spec, nodes));
				break;
			case "command":
				put("commands", name, {
					...spec,
					...sections(spec, ["context"], nodes),
					operations: mapped(spec.useCases, (ref) => ({ ref })),
				});
				break;
			case "output":
				put("outputs", name, {
					...spec,
					pipe: (Array.isArray(spec.pipe) ? spec.pipe : []).map((entry) => {
						const stage = object(entry);
						const kind = "sink" in stage ? "sink" : "transform";
						return { kind, name: stage[kind], options: stage.options };
					}),
				});
				break;
			case "exception":
				put("exceptions", name, spec);
				break;
			case "service":
				put("services", plainName(name), spec);
				break;
			case "job":
			case "schedule":
			case "subscription":
				put(`${node.kind}s`, plainName(name), spec);
				break;
		}
	}
	return sections_ as ProjectDescription;
}

/**
 * The declarations of an `afora.json` as the chunks `chunksOf` gives, read
 * from the complete spec, with no code generated or run. Takes what
 * `specGraphOf` takes. What is not a spec gives no chunk.
 *
 * @experimental
 */
export function chunksOfSpec(
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): Chunk[] {
	if (!isObject(spec)) return [];
	return chunksOf(descriptionOf(specGraphOf(spec, extended, options)));
}
