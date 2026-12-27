import {
	identityKeysOf,
	idWireTypeOf,
	optionalPluginKeys,
	pluginKeyTypesOf,
	recordPlugin,
	stdProperty,
} from "./catalog";
import { payloadTypesOf } from "./event-payload";
import { fieldsOfDecl, flagOf, rootOf, typesIn } from "./graph";
import { PROTOTYPE_KEYS } from "./json-patch";
import { type Field, parseField, parseFields } from "./model";
import { canonicalField } from "./normalize";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import { type CollectionKey, KIND_OF, type SpecIssue } from "./spec/types";
import { isLiteralEscape } from "./use-case";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];
type Fields = Readonly<Record<string, Field>>;
/** What the fields of a view are read from. */
type Decls = Pick<Scope, "decls">;

const PATH = /^\$(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*))*$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const typeField = (type: string, optional = false): Field => ({
	kind: "type",
	type,
	optional,
});

/** The collection of the spec `decl` is declared in: that of its kind, but for a view. */
export const collectionOfDecl = (decl: Decl): CollectionKey =>
	decl.view !== undefined
		? "views"
		: ((Object.keys(KIND_OF) as CollectionKey[]).find(
				(key) => KIND_OF[key] === decl.kind,
			) as CollectionKey);

/** What a view of the spec declares: `fields` by key, each a path, `{ view, of }` or `{ run }`. */
const partsOf = (view: Json) => ({
	of: view.of,
	include: isObject(view.include) ? view.include : undefined,
	fields: isObject(view.fields) ? view.fields : {},
});

/** Whether an include gives the number of children. */
const isCount = (child: unknown): boolean =>
	isObject(child) && child.count === true;

/** The names a view uses: its source, the children of its includes, its nested views and the types of its functions. */
export function viewNamesOf(view: Json): string[] {
	const { of, include, fields } = partsOf(view);
	const names: unknown[] = [of, ...Object.values(include ?? {})];
	for (const given of Object.values(fields)) {
		if (!isObject(given)) continue;
		names.push(given.view);
		if (typeof given.params === "string") names.push(given.params);
		else if (isObject(given.params)) {
			names.push(...typesIn(parseFields(given.params.fields, [], []) ?? {}));
		}
		const returns = parseField(given.returns, [], []);
		if (given.returns !== undefined && returns) {
			names.push(...typesIn({ returns }));
		}
	}
	return names.filter((name): name is string => typeof name === "string");
}

/**
 * The names the fields of a declaration use, and those of the payloads of the
 * events of an entity; for a view, those of what it is made from.
 */
export const typesOfDecl = (decl: Decl): string[] =>
	decl.view === undefined
		? [
				...typesIn(fieldsOfDecl(decl) ?? {}),
				...(decl.kind === "entity" ? payloadTypesOf(decl.spec) : []),
			]
		: viewNamesOf(decl.view);

// ---------------------------------------------------------------- the source

/** The keys of a declaration that hold something sensitive by its own options. */
function sensitiveKeysOf(decl: Decl): ReadonlySet<string> {
	const keys = new Set<string>();
	const { sensitive, plugins } = decl.spec;
	if (Array.isArray(sensitive)) for (const key of sensitive) keys.add(key);
	if (Array.isArray(plugins)) {
		for (const plugin of plugins) {
			const info =
				typeof plugin === "string" ? recordPlugin(plugin) : undefined;
			for (const key of info?.sensitive ?? []) keys.add(key);
		}
	}
	return keys;
}

/** Every key an instance of a record or an entity has, with its field. */
export function instanceFieldsOf(decl: Decl): Fields {
	const { spec } = decl;
	const fields: Record<string, Field> = {};
	if (decl.kind === "entity") {
		const expires = isObject(spec.expires) && spec.expires.after !== undefined;
		for (const key of [
			...identityKeysOf(spec),
			...(expires ? ["expiresAt"] : []),
		]) {
			const type =
				key === "id"
					? spec.id === "serial"
						? "integer"
						: spec.id === "uuid" || spec.id === "key"
							? "string"
							: "id"
					: key === "version"
						? "integer"
						: key === "expiresAt"
							? "dateTime"
							: key;
			fields[key] = {
				...typeField(type, key === "updatedAt" || key === "deletedAt"),
				...(key === "id" ? { wire: idWireTypeOf(spec) } : {}),
			} as Field;
		}
	}
	for (const plugin of Array.isArray(spec.plugins) ? spec.plugins : []) {
		if (typeof plugin !== "string") continue;
		const optional = optionalPluginKeys(plugin);
		for (const [key, text] of Object.entries(pluginKeyTypesOf(plugin))) {
			const type = text.replace(/\[\]$/, "");
			fields[key] = {
				// A property that is not a Std one is any value.
				...typeField(
					stdProperty(type)?.usable ? type : "json",
					optional.includes(key),
				),
				...(text.endsWith("[]") ? { list: {} } : {}),
			};
		}
	}
	return { ...fields, ...(fieldsOfDecl(decl) ?? {}) };
}

/** What a field that names a declaration holds. */
const declOfField = (field: Field, scope: Decls): Decl | undefined =>
	field.kind === "type" ? scope.decls.get(field.type) : undefined;

/** The fields of an object, and the keys of it that are sensitive. */
interface Inside {
	readonly fields: Fields;
	readonly sensitive: ReadonlySet<string>;
}

/** What is inside each declaration, read once however often it is named. */
const insides = new WeakMap<Decl, Inside>();

/** What is below `field`, when it is an object. */
function insideOf(field: Field, scope: Decls): Inside | undefined {
	if (field.kind === "inline") {
		return { fields: field.fields, sensitive: new Set() };
	}
	const decl = declOfField(field, scope);
	if (decl === undefined) return undefined;
	const known = insides.get(decl) ?? insideOfDecl(decl);
	if (known !== undefined) insides.set(decl, known);
	return known;
}

function insideOfDecl(decl: Decl): Inside | undefined {
	if (decl.kind === "record" || decl.kind === "entity") {
		return { fields: instanceFieldsOf(decl), sensitive: sensitiveKeysOf(decl) };
	}
	return decl.kind === "blueprint"
		? {
				fields: decl.viewFields ?? fieldsOfDecl(decl) ?? {},
				sensitive: new Set(),
			}
		: undefined;
}

const isSensitive = (field: Field, scope: Decls): boolean =>
	(field.kind === "type" && field.masked === true) ||
	flagOf(field, "sensitive", scope as Scope);

/** Whether a value of `field`, one property, may hold keys of its own. */
function holdsAnything(field: Field, scope: Decls): boolean {
	switch (field.kind) {
		case "file":
			return true;
		case "money":
			return typeof field.currency !== "string";
		case "type": {
			const root = rootOf(field.type, scope as Scope);
			return root?.kind === "std"
				? root.info.schemaType === "other"
				: root?.kind === "opaque";
		}
		default:
			return false;
	}
}

/** Where a path of the source ends. */
interface Place {
	readonly field: Field;
	/** Whether something before it may be missing. */
	readonly lacks: boolean;
	/** Whether a key on the path is sensitive. */
	readonly masked: boolean;
}

/** The place of `key` below `place`, or the keys that are there. */
function below(
	place: Place,
	key: string,
	scope: Decls,
): Place | readonly string[] {
	const { field } = place;
	const lacks = place.lacks || field.optional;
	if (field.list) {
		if (!/^[0-9]+$/.test(key)) return [];
		const { list: _, ...item } = field;
		return {
			...place,
			field: { ...item, optional: false } as Field,
			lacks: true,
		};
	}
	const inside = insideOf(field, scope);
	if (inside) {
		if (!Object.hasOwn(inside.fields, key)) return Object.keys(inside.fields);
		const child = inside.fields[key] as Field;
		return {
			field: child,
			lacks,
			masked:
				place.masked || inside.sensitive.has(key) || isSensitive(child, scope),
		};
	}
	return holdsAnything(field, scope)
		? { ...place, field: typeField("json"), lacks: true }
		: [];
}

/** The source of a view as one field, when what it names is declared. */
export function sourceOf(view: Json, scope: Decls): Field | undefined {
	const { of, include } = partsOf(view);
	if (typeof of !== "string") return undefined;
	const kind = scope.decls.get(of)?.kind;
	if (kind !== "entity" && kind !== "record" && kind !== "blueprint") {
		return undefined;
	}
	if (include === undefined) return typeField(of);
	const fields: Record<string, Field> = { entity: typeField(of) };
	for (const [name, child] of Object.entries(include)) {
		if (isCount(child)) fields[name] = typeField("integer");
		else if (typeof child === "string") {
			fields[name] = { ...typeField(child), list: {} } as Field;
		}
	}
	return { kind: "inline", fields, optional: false };
}

/** The place `path` names in `source`; what is wrong with it otherwise. */
function placeOf(
	source: Field,
	path: unknown,
	scope: Decls,
):
	| Place
	| {
			readonly wrong: string;
			readonly key?: string;
			readonly among: readonly string[];
	  } {
	if (typeof path !== "string" || !PATH.test(path)) {
		return {
			wrong: `${JSON.stringify(path)} is not a path, such as "$.title" or "$.author.name".`,
			among: [],
		};
	}
	let place: Place = { field: source, lacks: false, masked: false };
	for (const key of path.split(".").slice(1)) {
		const next = below(place, key, scope);
		if (Array.isArray(next)) {
			return {
				wrong: `"${path}" names no key of the source: ${next.length > 0 ? `"${key}" is not declared there.` : `nothing is below "${path.slice(0, path.indexOf(`.${key}`))}" by the name "${key}".`}`,
				key,
				among: next,
			};
		}
		place = next as Place;
	}
	return place;
}

// ------------------------------------------------------------- the blueprint

/** The type of the mask of `field`, as `toJSON` gives it: text for a property that holds one scalar, any value for the rest. */
export function maskTypeOf(field: Field, scope: Decls): "string" | "json" {
	const kind = declOfField(field, scope)?.kind;
	const isText =
		!field.list &&
		field.kind !== "inline" &&
		field.kind !== "variant" &&
		(kind === undefined || kind === "property") &&
		!holdsAnything(field, scope);
	return isText ? "string" : "json";
}

const maskOf = (field: Field, scope: Decls): Field =>
	({
		...typeField(maskTypeOf(field, scope), field.optional),
		masked: true,
	}) as Field;

/**
 * The bounds of what views give, written out: the fields of one, those of all
 * the views a spec declares, and how deep they go. Records and blueprints
 * that name each other twice at each level double what a view gives with
 * every level, so a short spec may ask for more than can be held.
 */
const MAX_FIELDS = 10_000;
const MAX_FIELDS_OF_ALL = 100_000;
const MAX_DEPTH = 64;

/** What a view gives is past a bound: its own, or that of all the views. */
class TooLarge extends Error {
	constructor(readonly ofAll: boolean) {
		super();
	}
}

/** Why a view gives more than can be checked. */
export interface TooLargeView {
	/** The key of its field at which it went past the bound. */
	readonly at: string;
	/** Which bound: its own, that of all the views, or one another view tells. */
	readonly bound: "own" | "all" | "told";
	/** The view that gives the most, for the bound of all. */
	readonly largest?: string;
}

/** What the views one spec declares have given so far. */
interface Written {
	fields: number;
	largest: { readonly name: string; readonly fields: number };
	/** Whether a view past a bound tells why. */
	told: boolean;
}

const nothingWritten = (): Written => ({
	fields: 0,
	largest: { name: "", fields: 0 },
	told: false,
});

/** How much `field` alone counts: one, and one more for each hundred values it lists, which are copied with it. */
function weightOf(field: Field): number {
	const listed =
		field.kind === "enum"
			? field.values
			: field.kind === "file"
				? field.types
				: field.kind === "money"
					? field.currency
					: undefined;
	return 1 + (Array.isArray(listed) ? Math.floor(listed.length / 100) : 0);
}

/** The fields of one view, counted while they are written out. */
class Budget {
	fields = 0;

	constructor(private readonly all: Written) {}

	/** Counts `field` at `depth`, and throws past a bound: no part of such a view is used. */
	take(field: Field, depth: number): void {
		const weight = weightOf(field);
		this.fields += weight;
		this.all.fields += weight;
		if (this.fields > MAX_FIELDS || depth > MAX_DEPTH) {
			throw new TooLarge(false);
		}
		if (this.all.fields > MAX_FIELDS_OF_ALL) throw new TooLarge(true);
	}
}

/** `field` as `toJSON` gives it: a record by its fields, what is sensitive masked. */
function jsonOf(
	field: Field,
	scope: Decls,
	budget: Budget,
	seen: readonly string[] = [],
	depth = 0,
): Field {
	budget.take(field, depth);
	if (field.kind === "type" && field.masked === true) return field;
	if (isSensitive(field, scope)) {
		const { list, ...item } = field;
		return { ...maskOf(item as Field, scope), ...(list ? { list } : {}) };
	}
	const modifiers = {
		optional: field.optional,
		...(field.list ? { list: field.list } : {}),
	};
	if (field.kind === "sequence") return typeField("integer", true);
	if (field.kind === "variant") {
		return {
			...field,
			variants: Object.fromEntries(
				Object.entries(field.variants).map(([tag, target]) => {
					const inner = jsonOf(
						"type" in target
							? typeField(target.type)
							: { kind: "inline", fields: target.fields, optional: false },
						scope,
						budget,
						seen,
						depth + 1,
					);
					return [
						tag,
						inner.kind === "inline"
							? { fields: inner.fields }
							: { type: (inner as { type: string }).type },
					];
				}),
			),
		};
	}
	const decl = declOfField(field, scope);
	// A cycle is told where the declarations are ordered.
	if (decl !== undefined && seen.includes(decl.name)) return field;
	const inside = insideOf(field, scope);
	if (inside === undefined || decl?.view !== undefined) return field;
	const within = decl === undefined ? seen : [...seen, decl.name];
	const fields = Object.fromEntries(
		Object.entries(inside.fields).map(([key, child]) => {
			if (!inside.sensitive.has(key)) {
				return [key, jsonOf(child, scope, budget, within, depth + 1)];
			}
			budget.take(child, depth + 1);
			return [key, maskOf(child, scope)];
		}),
	);
	// A blueprint that is already what its JSON is keeps its name.
	if (
		decl?.kind === "blueprint" &&
		Object.entries(fields).every(([key, child]) => child === inside.fields[key])
	) {
		return field;
	}
	return { kind: "inline", fields, ...modifiers };
}

const lacking = (field: Field, lacks: boolean): Field =>
	lacks && !field.optional ? { ...field, optional: true } : field;

/** The field of the blueprint of a view that `given` declares; `undefined` for one that is wrong. */
function fieldOfView(
	given: unknown,
	source: Field,
	scope: Decls,
	budget: Budget,
): Field | undefined {
	if (typeof given === "string") {
		const place = placeOf(source, given, scope);
		if ("wrong" in place) return undefined;
		return lacking(
			place.masked
				? maskOf(place.field, scope)
				: jsonOf(place.field, scope, budget),
			place.lacks,
		);
	}
	if (!isObject(given)) return undefined;
	if (Object.hasOwn(given, "view")) {
		const place = placeOf(source, given.of, scope);
		if ("wrong" in place || typeof given.view !== "string") return undefined;
		return lacking(
			{
				...typeField(given.view, place.field.optional),
				...(place.field.list ? { list: {} } : {}),
			} as Field,
			place.lacks,
		);
	}
	const returns =
		given.returns === undefined ? undefined : parseField(given.returns, [], []);
	return returns && jsonOf(returns, scope, budget);
}

/** The fields of the blueprint the view `name` is, unless it goes past a bound. */
function readView(
	name: string,
	view: Json,
	scope: Decls,
	written: Written,
): { readonly fields: Fields } | { readonly tooLarge: TooLargeView } {
	const source = sourceOf(view, scope);
	if (source === undefined) return { fields: {} };
	const fields: Record<string, Field> = {};
	const budget = new Budget(written);
	for (const [key, given] of Object.entries(partsOf(view).fields)) {
		try {
			const field = fieldOfView(given, source, scope, budget);
			if (field && NAME.test(key) && !PROTOTYPE_KEYS.has(key)) {
				fields[key] = field;
			}
		} catch (error) {
			if (!(error instanceof TooLarge)) throw error;
			// The total is told once, and only when no view is past its own bound.
			const bound = !error.ofAll ? "own" : written.told ? "told" : "all";
			written.told = true;
			return { tooLarge: { at: key, bound, largest: written.largest.name } };
		}
	}
	if (budget.fields > written.largest.fields) {
		written.largest = { name, fields: budget.fields };
	}
	return { fields };
}

/** The fields of the blueprint a view is; one whose path is wrong is left out, and a view too large to check has none. */
export function viewFieldsOf(view: Json, scope: Decls): Fields {
	const read = readView("", view, scope, nothingWritten());
	return "fields" in read ? read.fields : {};
}

/**
 * The declaration of a view as that of the blueprint it is: `fields` are
 * those of what it gives, read from its source, and `view` is what the spec
 * says.
 */
function withViewFields(decl: Decl, scope: Decls, written: Written): Decl {
	const view = decl.spec;
	const read = readView(decl.name, view, scope, written);
	if ("tooLarge" in read) {
		return { ...decl, view, tooLarge: read.tooLarge, spec: { fields: {} } };
	}
	const fields = Object.fromEntries(
		Object.entries(read.fields).map(([key, field]) => [
			key,
			canonicalField(field),
		]),
	);
	return { ...decl, view, viewFields: read.fields, spec: { fields } };
}

/**
 * Makes each view of `decls` the blueprint it is, after every declaration it
 * is read from: the order they are declared in says nothing. One in a cycle,
 * which the validator reports, is left without the fields that need itself.
 */
export function resolveViews(decls: Map<string, Decl>): void {
	const visited = new Set<string>();
	// The views of each spec it extends have a total of their own.
	const writtenBy = new Map<string, Written>();
	const writtenOf = ({ via, origin }: Decl): Written => {
		const spec = via === undefined ? "" : JSON.stringify([via, origin]);
		const written = writtenBy.get(spec) ?? nothingWritten();
		writtenBy.set(spec, written);
		return written;
	};
	const visit = (name: string): void => {
		const decl = decls.get(name);
		if (decl === undefined || visited.has(name)) return;
		visited.add(name);
		for (const used of typesOfDecl(decl)) visit(used);
		if (decl.view !== undefined) {
			decls.set(name, withViewFields(decl, { decls }, writtenOf(decl)));
		}
	};
	for (const name of [...decls.keys()]) visit(name);
}

// ----------------------------------------------------------------- the check

/**
 * Whether something sensitive is in the values of `field`, at any depth. Each
 * declaration is read once, however often it is named, so nothing bounds the
 * walk and no key is left unread.
 */
function holdsSensitive(field: Field, scope: Decls): boolean {
	const seen = new Set<string>();
	const pending: Field[] = [field];
	for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
		if (isSensitive(next, scope)) return true;
		if (next.kind === "variant") {
			for (const target of Object.values(next.variants)) {
				pending.push(
					"type" in target
						? typeField(target.type)
						: { kind: "inline", fields: target.fields, optional: false },
				);
			}
			continue;
		}
		const decl = declOfField(next, scope);
		if (decl !== undefined) {
			if (seen.has(decl.name)) continue;
			seen.add(decl.name);
		}
		const inside = insideOf(next, scope);
		if (inside === undefined) continue;
		if (inside.sensitive.size > 0) return true;
		for (const child of Object.values(inside.fields)) pending.push(child);
	}
	return false;
}

/** Whether a text that starts with `$` is somewhere in `value`. */
const holdsPath = (value: unknown): boolean =>
	typeof value === "string"
		? value.startsWith("$")
		: typeof value === "object" &&
			value !== null &&
			Object.values(value).some(holdsPath);

/** What `checkView` takes from the validator. */
interface ViewCheck {
	readonly scope: Scope;
	readonly issues: SpecIssue[];
	/** Checks `fields` declared in place, and gives them parsed. */
	readonly inline: (value: unknown, path: Path) => Fields | undefined;
	/** Checks the import of a function. */
	readonly importOf: (value: Json, path: Path) => void;
}

/** Checks a view as `viewOf` does when it is declared; each issue is where it is in the view. */
export function checkView(
	decl: Decl,
	{ scope, issues, inline, importOf }: ViewCheck,
): void {
	const view = decl.view as Json;
	const at = ["views", decl.name];
	const told = issues.length;
	const fail = (
		path: Path,
		code: string,
		message: string,
		meant?: Parameters<typeof issue>[3],
	): void => {
		issues.push(issue([...at, ...path], code, message, meant));
	};
	const only = (value: Json, keys: readonly string[], path: Path): void => {
		for (const key of Object.keys(value)) {
			if (keys.includes(key)) continue;
			fail(
				[...path, key],
				"unknown_key",
				`"${key}" is not a valid key here. Valid keys: ${keys.join(", ")}.`,
				{ name: key, among: keys },
			);
		}
	};
	const reserved = (key: string, path: Path): void =>
		fail(
			path,
			"reserved_key",
			`"${key}" is a key of the prototype of every object, which @afora/core refuses as a key of a blueprint; rename it.`,
		);
	only(view, ["of", "include", "fields"], []);

	const names = (kinds: readonly string[]) =>
		[...scope.decls.values()]
			.filter((other) => kinds.includes(other.kind))
			.map((other) => other.name);
	const sources = ["entity", "record", "blueprint"];
	const target =
		typeof view.of === "string" ? scope.decls.get(view.of) : undefined;
	if (target === undefined || !sources.includes(target.kind)) {
		fail(
			["of"],
			"unknown_type",
			`${JSON.stringify(view.of ?? null)} is not a declared entity, record or blueprint: "of" names what the view is of.`,
			{ name: view.of, among: names(sources) },
		);
		return;
	}
	if (view.include !== undefined) {
		if (!isObject(view.include) || Object.keys(view.include).length === 0) {
			fail(
				["include"],
				"invalid_view",
				'"include" must hold the children the read gives, by name.',
			);
			return;
		}
		if (target.kind !== "entity") {
			fail(
				["include"],
				"invalid_view",
				`"${target.name}" is a ${target.kind}: a read with include gives an entity.`,
			);
		}
		for (const [name, child] of Object.entries(view.include)) {
			const path = ["include", name];
			if (PROTOTYPE_KEYS.has(name)) {
				reserved(name, path);
				continue;
			}
			if (name === "entity" || !NAME.test(name)) {
				fail(
					path,
					"invalid_view",
					`"${name}" cannot be the name of an include.`,
				);
			}
			if (isObject(child)) {
				if (child.count !== true || Object.keys(child).length !== 1) {
					fail(
						path,
						"invalid_view",
						'Expected the entity of the children, or { "count": true } for their number.',
					);
				}
			} else if (
				typeof child !== "string" ||
				scope.decls.get(child)?.kind !== "entity"
			) {
				fail(
					path,
					"unknown_type",
					`${JSON.stringify(child)} is not a declared entity.`,
					{ name: child, among: names(["entity"]) },
				);
			}
		}
	}
	if (!isObject(view.fields) || Object.keys(view.fields).length === 0) {
		fail(["fields"], "invalid_fields", "A view needs at least one field.");
		return;
	}
	const source = sourceOf(view, scope) as Field;
	const runs = new Set<string>();

	/** The place `text` names, once told what is wrong with it. */
	const place = (text: unknown, path: Path): Place | undefined => {
		const found = placeOf(source, text, scope);
		if (!("wrong" in found)) return found;
		fail(
			path,
			"unknown_path",
			found.wrong,
			found.key === undefined
				? undefined
				: { name: found.key, among: found.among },
		);
		return undefined;
	};

	for (const [key, given] of Object.entries(view.fields)) {
		const path = ["fields", key];
		if (PROTOTYPE_KEYS.has(key)) {
			reserved(key, path);
			continue;
		}
		if (!NAME.test(key)) {
			fail(path, "invalid_name", `"${key}" is not a valid key of a view.`);
			continue;
		}
		if (typeof given === "string") {
			place(given, path);
			continue;
		}
		if (!isObject(given)) {
			fail(
				path,
				"invalid_view",
				'A field of a view is a path ("$.title"), { "view", "of" } or { "run", "fn", "returns" }.',
			);
			continue;
		}
		if (Object.hasOwn(given, "view") || !Object.hasOwn(given, "run")) {
			only(given, ["view", "of"], path);
			const nested =
				typeof given.view === "string"
					? scope.decls.get(given.view)
					: undefined;
			if (nested?.view === undefined) {
				fail(
					[...path, "view"],
					"unknown_view",
					`${JSON.stringify(given.view ?? null)} is not a declared view.`,
					{
						name: given.view,
						among: [...scope.decls.values()]
							.filter((other) => other.view !== undefined)
							.map((other) => other.name),
					},
				);
			}
			const found = place(given.of, [...path, "of"]);
			if (!found || nested?.view === undefined) continue;
			if (found.masked) {
				fail(
					[...path, "of"],
					"invalid_view",
					`"${given.of}" is sensitive, and has no view.`,
				);
			} else if (
				nested.view.include !== undefined ||
				found.field.kind !== "type" ||
				found.field.type !== nested.view.of
			) {
				fail(
					[...path, "of"],
					"invalid_view",
					`"${given.of}" does not hold what "${nested.name}" is of (${nested.view.of}).`,
				);
			}
			continue;
		}
		only(given, ["run", "fn", "args", "params", "returns"], path);
		if (
			typeof given.run !== "string" ||
			!NAME.test(given.run) ||
			runs.has(given.run)
		) {
			fail(
				[...path, "run"],
				"invalid_view",
				"run must be an identifier, unique in the view.",
			);
		} else runs.add(given.run);
		if (!isObject(given.fn) || typeof given.fn.import !== "string") {
			fail(
				[...path, "fn"],
				"invalid_import",
				'fn must be { "import": "./file.ts#function" }.',
			);
		} else importOf(given.fn, [...at, ...path, "fn"]);
		if (given.returns === undefined) {
			fail(
				[...path, "returns"],
				"invalid_view",
				'"returns" is the field the function gives, as "string".',
			);
		} else inline({ returns: given.returns }, [...at, ...path]);
		const args = given.args ?? [];
		if (!Array.isArray(args)) {
			fail([...path, "args"], "invalid_view", "args must be a list.");
			continue;
		}
		for (const [index, arg] of args.entries()) {
			const here = [...path, "args", index];
			if (typeof arg === "string" && arg.startsWith("$")) {
				const found = place(arg, here);
				if (found && (found.masked || holdsSensitive(found.field, scope))) {
					fail(
						here,
						"invalid_view",
						`"${arg}" is or holds something sensitive, which no function of a view is given.`,
					);
				}
			} else if (
				holdsPath(arg) &&
				!(isObject(arg) && Object.keys(arg).join() === "literal")
			) {
				fail(here, "invalid_view", "An argument is a path or a JSON value.");
			}
		}
		if (given.params === undefined) {
			if (args.length > 0) {
				fail(
					[...path, "args"],
					"run_without_params",
					'run with "args" needs "params": a blueprint whose keys match the args by position, so they are checked before the function runs.',
				);
			}
			continue;
		}
		let params: Fields | undefined;
		if (typeof given.params === "string") {
			const named = scope.decls.get(given.params);
			if (named?.kind === "blueprint") params = fieldsOfDecl(named);
			else {
				fail(
					[...path, "params"],
					"unknown_blueprint",
					`"${given.params}" is not a declared blueprint.`,
				);
			}
		} else {
			params = inline(
				isObject(given.params) ? given.params.fields : given.params,
				[...at, ...path, "params", "fields"],
			);
		}
		const count = params && Object.keys(params).length;
		if (count !== undefined && count !== args.length) {
			fail(
				[...path, "params"],
				"invalid_args",
				`params declares ${count} parameter(s), args gives ${args.length}.`,
			);
		}
	}
	if (issues.length > told) return;
	if (decl.tooLarge !== undefined) {
		const { at: key, bound, largest } = decl.tooLarge;
		if (bound === "told") return;
		const given = view.fields[key];
		const hint =
			'Give the paths of what a view shows, or a nested { "view", "of" }, in place of whole records.';
		fail(
			["fields", key],
			"invalid_view",
			bound === "all"
				? `The views of this spec give more than ${MAX_FIELDS_OF_ALL.toLocaleString("en")} fields in all, too many to check, and "${decl.name}" is the first past them. The one that gives the most is "${largest}". ${hint}`
				: `${typeof given === "string" ? `"${given}" of "${target.name}"` : `What "${key}" gives`} is too large to check: a view gives at most ${MAX_FIELDS.toLocaleString("en")} fields, with those of the records and blueprints in it, and ${MAX_DEPTH} levels. ${hint}`,
		);
		return;
	}
	// Nothing was found wrong, so the blueprint of the view has every field.
	for (const key of Object.keys(view.fields)) {
		if (Object.hasOwn(decl.viewFields ?? {}, key)) continue;
		fail(
			["fields", key],
			"invalid_view",
			`What "${key}" gives cannot be told from its source.`,
		);
	}
}

// ----------------------------------------------------------------- in a step

/** `{ view, of }` in a `return`: the view of a value, by the name of a declared one. */
export const isViewValue = (
	value: unknown,
	scope: Decls,
): value is { readonly view: string; readonly of: unknown } =>
	isObject(value) &&
	Object.keys(value).length === 2 &&
	Object.hasOwn(value, "of") &&
	typeof value.view === "string" &&
	scope.decls.get(value.view)?.view !== undefined;

/** The views a `return` applies, at any depth. */
export function viewsInReturn(value: unknown, scope: Decls): string[] {
	if (isViewValue(value, scope)) return [value.view];
	// What a literal holds is data, even in the shape of a view.
	if (isLiteralEscape(value)) return [];
	if (typeof value !== "object" || value === null) return [];
	return Object.values(value).flatMap((item) => viewsInReturn(item, scope));
}

/** A view of the spec in its canonical form: its `params` and `returns` as every field is. */
export function canonicalView(view: Json): Json {
	const { of, include, fields } = partsOf(view);
	return {
		of,
		...(include === undefined ? {} : { include: { ...include } }),
		fields: Object.fromEntries(
			Object.entries(fields).map(([key, given]) => {
				if (!isObject(given) || !Object.hasOwn(given, "run")) {
					return [key, isObject(given) ? { ...given } : given];
				}
				const { params, returns, args, ...rest } = given;
				const field =
					returns === undefined ? undefined : parseField(returns, [], []);
				const parsed = isObject(params)
					? parseFields(params.fields, [], [])
					: undefined;
				return [
					key,
					{
						...rest,
						...(Array.isArray(args) && args.length > 0 ? { args } : {}),
						...(params === undefined
							? {}
							: {
									params: parsed
										? {
												fields: Object.fromEntries(
													Object.entries(parsed).map(([name, param]) => [
														name,
														canonicalField(param),
													]),
												),
											}
										: params,
								}),
						...(field ? { returns: canonicalField(field) } : {}),
					},
				];
			}),
		),
	};
}
