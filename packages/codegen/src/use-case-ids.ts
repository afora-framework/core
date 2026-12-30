import { genericUseCase, type IdWireType, idWireTypeOf } from "./catalog";
import { type Field, parseField, parseFields } from "./model";
import { scopeOfRepository } from "./repository-scope";
import { type Scope, scopeOf } from "./scope";
import { isListResponseSpec, isObject } from "./spec/field";
import type { Spec, SpecIssue } from "./spec/types";
import { viewFieldsOf } from "./views";
import { filterKeysOf } from "./where-operators";

/**
 * The ids on the wire of a use case, by path, each with its wire type. A path
 * is dotted, with `[]` for the item of a list (`items[].id`). An id is the
 * `id` of each entity the input or the response holds (an entity is given
 * whole, at any depth), a key a standard use case takes for an entity
 * (`authorId`), and a field of the Std property `id`.
 *
 * The work is bounded, however often blueprints name each other: at most
 * 1,000 paths per side, 20,000 fields and variants read per side and 64 types one inside
 * another. `truncated` says that a bound was reached and paths are missing.
 */
export interface UseCaseIds {
	readonly input: Readonly<Record<string, IdWireType>>;
	readonly response: Readonly<Record<string, IdWireType>>;
	/** A bound was reached: there may be paths that are not listed. */
	readonly truncated?: true;
}

type Json = Record<string, unknown>;

/** The spec name of the Std property of an id made by the default strategy. */
const ID_PROPERTY = "id";

/** The bounds of one side (input or response) of a use case. */
const MAX_PATHS = 1_000;
const MAX_VISITS = 20_000;
const MAX_DEPTH = 64;

/** The use cases whose input takes the keys of the entity (an entity by `<key>Id`). */
const CREATING = new Set(["create", "register", "apiKeyCreate"]);

const join = (prefix: string, key: string): string =>
	prefix === "" ? key : `${prefix}.${key}`;

const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: isObject(value)
			? Object.keys(value)
			: [];

/** Finds the ids of the fields of one spec, one side at a time. */
class IdWalk {
	private paths = 0;
	private visits = 0;
	/** No more work on this side: it has all its paths, or read all it may. */
	private full = false;
	/** Whether any side was cut. */
	truncated = false;
	private scope: Scope | undefined;
	private readonly parsed = new Map<string, ReturnType<typeof parseFields>>();

	constructor(private readonly spec: Json) {}

	/** Starts the next side. */
	reset(): void {
		this.paths = 0;
		this.visits = 0;
		this.full = false;
	}

	private cut(): void {
		this.full = true;
		this.truncated = true;
	}

	/** Lists `path`, unless the side already has as many as it may. */
	add(out: Record<string, IdWireType>, path: string, wire: IdWireType): void {
		if (!Object.hasOwn(out, path)) {
			if (this.paths >= MAX_PATHS) {
				this.cut();
				return;
			}
			this.paths += 1;
		}
		out[path] = wire;
	}

	/** Counts one step of the work; false when the side has no more. */
	private visit(): boolean {
		if (this.full) return false;
		this.visits += 1;
		if (this.visits <= MAX_VISITS) return true;
		this.cut();
		return false;
	}

	private collection(key: string): Json {
		const value = this.spec[key];
		return isObject(value) ? value : {};
	}

	/** The declaration of an entity, by name. */
	entity(name: string): Json | undefined {
		const value = this.collection("entities")[name];
		return isObject(value) ? value : undefined;
	}

	/** The fields of a blueprint, record or entity, parsed. */
	fieldsOf(name: string): Record<string, Field> | undefined {
		const known = this.parsed.get(name);
		if (known !== undefined) return known;
		for (const key of ["entities", "records", "blueprints"]) {
			const value = this.collection(key)[name];
			if (isObject(value)) {
				const fields = parseFields(value.fields, [], []);
				this.parsed.set(name, fields);
				return fields;
			}
		}
		const view = this.collection("views")[name];
		if (!isObject(view)) return undefined;
		// A view gives what its source holds, so it is read with the declarations.
		this.scope ??= scopeOf({ ...this.spec, extends: undefined }, {}, []);
		const fields = { ...viewFieldsOf(view, this.scope) };
		this.parsed.set(name, fields);
		return fields;
	}

	/** The ids of `fields` under `prefix`, into `out`. */
	walk(
		fields: Readonly<Record<string, Field>> | undefined,
		prefix: string,
		out: Record<string, IdWireType>,
		seen: ReadonlySet<string> = new Set(),
	): void {
		for (const [key, field] of Object.entries(fields ?? {})) {
			if (this.full) return;
			this.field(field, join(prefix, key), out, seen);
		}
	}

	/** The ids of one field at `path`. */
	field(
		field: Field,
		at: string,
		out: Record<string, IdWireType>,
		seen: ReadonlySet<string> = new Set(),
	): void {
		if (!this.visit()) return;
		const path = field.list === undefined ? at : `${at}[]`;
		if (field.kind === "inline") {
			this.walk(field.fields, path, out, seen);
		} else if (field.kind === "variant") {
			for (const target of Object.values(field.variants)) {
				// A target is work even when it holds no field.
				if (!this.visit()) return;
				if ("type" in target) this.type(target.type, path, out, seen);
				else this.walk(target.fields, path, out, seen);
			}
		} else if (field.kind === "type" && field.wire !== undefined) {
			this.add(out, path, field.wire);
		} else if (field.kind === "type") {
			this.type(field.type, path, out, seen);
		}
	}

	/**
	 * The ids of a value of the type `type` at `path`. An entity is given
	 * whole, as `toJSON` writes it and a written use case takes it: its `id`
	 * and the ids of its keys, at any depth.
	 */
	type(
		type: string,
		path: string,
		out: Record<string, IdWireType>,
		seen: ReadonlySet<string> = new Set(),
	): void {
		if (this.full) return;
		if (type === ID_PROPERTY) {
			this.add(out, path, "string");
			return;
		}
		if (seen.has(type)) return;
		// A type past the depth is left out; its siblings are still read.
		if (seen.size >= MAX_DEPTH) {
			this.truncated = true;
			return;
		}
		const entity = this.entity(type);
		if (entity !== undefined) {
			this.add(out, join(path, "id"), idWireTypeOf(entity));
		}
		this.walk(this.fieldsOf(type), path, out, new Set([...seen, type]));
	}

	/** The fields of the input or response of a use case: a blueprint name or `{ fields }`. */
	blueprintFields(value: unknown): Record<string, Field> | undefined {
		if (typeof value === "string") return this.fieldsOf(value);
		return isObject(value) ? parseFields(value.fields, [], []) : undefined;
	}
}

/** The ids of a use case declared with its input and response (steps or code). */
function writtenIdsOf(walk: IdWalk, value: Json): UseCaseIds {
	const input: Record<string, IdWireType> = {};
	const response: Record<string, IdWireType> = {};
	walk.walk(walk.blueprintFields(value.input), "", input);
	walk.reset();
	if (isListResponseSpec(value.response)) {
		const field = parseField(value.response, [], [] as SpecIssue[]);
		if (field) walk.field(field, "", response);
	} else {
		walk.walk(walk.blueprintFields(value.response), "", response);
	}
	return { input, response };
}

/**
 * The ids of a standard use case: the paths of the catalog for the id of its
 * entity, the keys of the entity its input takes, and what its response
 * holds of the entity.
 */
function genericIdsOf(walk: IdWalk, spec: Json, value: Json): UseCaseIds {
	const input: Record<string, IdWireType> = {};
	const response: Record<string, IdWireType> = {};
	const generic = String(value.generic);
	const repositories = isObject(spec.repositories) ? spec.repositories : {};
	const repository = repositories[String(value.repository)];
	const name = isObject(repository) ? repository.entity : undefined;
	const entity = typeof name === "string" ? walk.entity(name) : undefined;
	const ids = genericUseCase(generic)?.ids;
	if (typeof name !== "string" || entity === undefined || ids === undefined) {
		return { input, response };
	}
	const options = isObject(value.options) ? value.options : {};
	const as = typeof options.as === "string" ? options.as : "item";
	const taken = [
		...ids.input,
		// A code of `changeEmail` is used with the account it moves.
		...(generic === "emailVerifyFinish" && options.code === true ? ["id"] : []),
	];
	for (const path of taken) walk.add(input, path, idWireTypeOf(entity));
	const fields = walk.fieldsOf(name) ?? {};
	const owner = isObject(options.owner)
		? typeof options.owner.key === "string"
			? options.owner.key
			: "ownerId"
		: undefined;
	// The tenant comes from the context, never from the input.
	const scopeKey = isObject(repository)
		? scopeOfRepository({ spec: repository })?.key
		: undefined;
	if (CREATING.has(generic)) {
		const left = new Set([
			...strings(options.omit),
			...strings(options.values),
			...strings(options.computed),
			...(owner === undefined ? [] : [owner]),
			...(scopeKey === undefined ? [] : [scopeKey]),
		]);
		// A natural key is an id the entity does not make: the input gives it.
		if (entity.id === "key") walk.add(input, "id", idWireTypeOf(entity));
		for (const [key, field] of Object.entries(fields)) {
			if (left.has(key)) continue;
			const held = field.kind === "type" ? walk.entity(field.type) : undefined;
			if (held !== undefined) {
				// A required entity is taken by its id; others are left out.
				if (field.list === undefined && !field.optional) {
					walk.add(input, `${key}Id`, idWireTypeOf(held));
				}
			} else walk.field(field, key, input);
		}
	} else {
		// update takes its change keys; list its where keys: scalars, never an entity.
		const keys =
			generic === "update"
				? strings(entity.change)
				: generic === "list" || generic === "report"
					? [
							...strings(options.where),
							...filterKeysOf(options.filter).flatMap(({ key, range }) =>
								range ? [] : [key],
							),
						]
					: [];
		for (const key of keys) {
			if (key === scopeKey) continue;
			const field = fields[key];
			if (field?.kind === "type" && field.type === ID_PROPERTY) {
				walk.add(input, key, "string");
			}
		}
	}
	walk.reset();
	for (const path of ids.response) {
		const prefix = path.slice(0, -".id".length);
		const named =
			prefix === "item" || prefix.startsWith("item.")
				? `${as}${prefix.slice("item".length)}`
				: prefix;
		walk.type(name, named, response);
	}
	return { input, response };
}

/**
 * The ids on the wire of the use case `name` of `spec` (or of a use case
 * declaration given in place), by path, each `"string"` or `"integer"` as
 * the strategy of its entity says (see `idWireTypeOf`). Empty when the use
 * case is unknown.
 */
export function useCaseIdsOf(spec: Spec, name: string | Json): UseCaseIds {
	const source = spec as unknown as Json;
	const useCases = isObject(source.useCases) ? source.useCases : {};
	const value = typeof name === "string" ? useCases[name] : name;
	const walk = new IdWalk(source);
	if (!isObject(value)) return { input: {}, response: {} };
	const ids =
		typeof value.generic === "string"
			? genericIdsOf(walk, source, value)
			: writtenIdsOf(walk, value);
	return walk.truncated ? { ...ids, truncated: true } : ids;
}
