import { Type } from "typebox";
import { blueprintFromProperties } from "../blueprint/blueprint";
import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList, listOf } from "../blueprint/list";
import { optionalOf } from "../blueprint/optional";
import { withParse } from "../blueprint/parse";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import { propertyOf } from "../property/property";
import {
	isScalarProperty,
	jsonFieldOf,
	maskedFieldOf,
	sensitiveKeysOfRecord,
} from "../record/json-blueprint";
import { isMarked } from "../record/marks";
import {
	maskAll,
	maskValueOf,
	sensitiveKeysOf,
	sensitiveVersion,
} from "../record/mask";
import { sensitiveMarksOf } from "../record/sensitive";
import { withStandard } from "../standard/standard";
import { Kind } from "../symbols/kind";
import {
	isField,
	type Json,
	setViewDefinition,
	type ViewDefinition,
	viewDefinitionOf,
} from "./definition";
import { InvalidViewDeclaration, InvalidViewValue } from "./exceptions";
import type {
	CheckedViewFields,
	ComputedViewField,
	NestedView,
	View,
	ViewFields,
	ViewIncludes,
	ViewProperties,
	ViewSource,
	ViewSourceValue,
} from "./types/view.interface";

/** The number of children of an include with `count`. */
const Count = propertyOf({
	name: "count",
	schema: Type.Integer({ minimum: 0 }),
});
/** What is below a property that holds any value. */
const Anything = propertyOf({ name: "value", schema: Type.Unknown() });

/** What tells `jsonFieldOf` what is masked. */
const Masked = { keysOf: sensitiveKeysOf, marksOf: sensitiveMarksOf } as const;

const PATH = /^\$(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*))*$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Where a path of the source ends. */
interface Place {
	readonly field: BlueprintField;
	/** Whether something before it may be missing. */
	readonly lacks: boolean;
	/** Whether a key on the path is sensitive. */
	readonly masked: boolean;
}

/** The place of `key` below `place`, or the keys that are there. */
function below(place: Place, key: string): Place | readonly string[] {
	const { field } = place;
	const record = recordFieldOf(field);
	if (record !== undefined || isBlueprint(field)) {
		const { properties, optional } =
			record === undefined
				? (field as AnyBlueprint)
				: {
						properties: record.record.blueprint.properties,
						optional: record.optional,
					};
		if (!Object.hasOwn(properties, key)) return Object.keys(properties);
		const child = properties[key] as BlueprintField;
		const sensitive =
			record === undefined
				? sensitiveKeysOf(field as object)
				: [
						...sensitiveKeysOfRecord(record.record),
						...sensitiveKeysOf(record.record.blueprint),
					];
		return {
			field: child,
			lacks: place.lacks || optional,
			masked:
				place.masked ||
				sensitive.includes(key) ||
				isMarked(child, "sensitive", { lists: true }),
		};
	}
	if (isBlueprintList(field)) {
		return /^[0-9]+$/.test(key)
			? { ...place, field: field.item, lacks: true }
			: [];
	}
	return isProperty(field) && !isScalarProperty(field)
		? { ...place, field: Anything, lacks: true }
		: [];
}

const pathOf = (text: string): readonly string[] => text.split(".").slice(1);

/** The value at `path` of the JSON of a source: `null` where that is the value, `undefined` where there is none. */
function valueAt(json: unknown, path: readonly string[]): unknown {
	let current = json;
	for (const key of path) {
		if (
			typeof current !== "object" ||
			current === null ||
			!Object.hasOwn(current, key)
		) {
			return undefined;
		}
		current = (current as Json)[key];
	}
	return current;
}

/** Whether a string that starts with `$`, a path, is somewhere in `value`. */
function holdsPath(value: unknown): boolean {
	if (typeof value === "string") return value.startsWith("$");
	return (
		typeof value === "object" &&
		value !== null &&
		Object.values(value).some(holdsPath)
	);
}

const isJson = (value: unknown): boolean =>
	value === null ||
	["string", "number", "boolean"].includes(typeof value) ||
	(Array.isArray(value)
		? value.every(isJson)
		: isObject(value) && Object.values(value).every(isJson));

function isObject(value: unknown): value is Json {
	if (typeof value !== "object" || value === null) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

const isLiteral = (value: unknown): value is { readonly literal: unknown } =>
	isObject(value) &&
	Object.keys(value).length === 1 &&
	Object.hasOwn(value, "literal");

/** A field of a view, ready to be made. */
interface Made {
	readonly field: BlueprintField;
	readonly value: (json: unknown) => unknown;
}

/** A view as it is made while its source keeps the same sensitive keys. */
interface Built {
	readonly made: ReadonlyMap<string, Made>;
	readonly blueprint: AnyBlueprint;
	/** What it was made from that may change: the marks of its source and of what its functions give, and the fields of its nested views. */
	readonly marks: readonly unknown[];
}

/** The source of a view as one field: the class or blueprint, or the object an include gives. */
function sourceFieldOf(
	of: ViewSource,
	include: ViewIncludes | undefined,
	fail: (reason: string) => never,
): BlueprintField {
	if (!isRecordClass(of) && !(isBlueprint(of) && !of.optional)) {
		fail("it is of a record, an entity or a blueprint.");
	}
	if (include === undefined) return of;
	if (!isObject(include) || Object.keys(include).length === 0) {
		fail("include must hold the children the read gives, by name.");
	}
	if (!isRecordClass(of)) {
		fail("the source of an include is an entity.");
	}
	const children: IBlueprintCollection = { entity: of };
	for (const [name, child] of Object.entries(include)) {
		if (name === "entity" || name === "__proto__" || !NAME.test(name)) {
			fail(`"${name}" cannot be the name of an include.`);
		}
		if (isRecordClass(child)) children[name] = listOf(child);
		else if (isObject(child) && child.count === true) children[name] = Count;
		else fail(`the include "${name}" is an entity class or { count: true }.`);
	}
	return blueprintFromProperties([], children);
}

/**
 * A view: what a response shows of a record, an entity or a blueprint, or of
 * what a read with `include` gives. Each field is a path of the source
 * (`"$.author.name"`), another view of a value or of each item of a list
 * (`{ view: AuthorView, of: "$.author" }`), or what a function computes from
 * values of the source (`{ run, fn, args, params, returns }`).
 *
 * It is a blueprint, so it is the `response` of a use case, or a field of
 * one, as it is; `present` makes the view of a value, and so does
 * `{ return: { view: PostView, of: "$post" } }` in steps. A field is optional
 * when something on its path is. What the source declares sensitive is
 * masked, and cannot be given to a function, also when the record that
 * declares it so comes after the view: a field that is refused for it then
 * throws where the view is first used, by `applicationOf` or by `present`.
 * `join` and `sliceOf` copy the fields the view has at that moment.
 *
 * @throws {@link InvalidViewDeclaration} for a path the source lacks, or a field that is none of these.
 * @experimental
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, viewOf } from "@afora/core";
 *
 * class Author extends entityOf(blueprintOf((ctx) => ({ name: ctx.text }))) {}
 * class Post extends entityOf(
 * 	blueprintOf((ctx) => ({ title: ctx.text, author: Author })),
 * ) {}
 *
 * const PostView = viewOf(Post, { title: "$.title", author: "$.author.name" });
 * const author = new Author({ name: "Ana" });
 * PostView.present(new Post({ title: "Hi", author })); // { title: "Hi", author: "Ana" }
 * ```
 */
export function viewOf<
	const Source extends ViewSource,
	const Fields extends ViewFields,
	const Includes extends ViewIncludes = Record<never, never>,
>(
	source: Source,
	fields: Fields & CheckedViewFields<Source, Includes, Fields>,
	options: { readonly include?: Includes } = {},
): View<
	ViewSourceValue<Source, Includes>,
	ViewProperties<Source, Includes, Fields>
> {
	const fail = (reason: string, field?: string): never => {
		throw new InvalidViewDeclaration({
			source: "viewOf",
			details: { reason, ...(field === undefined ? {} : { field }) },
		});
	};
	const include = options.include as ViewIncludes | undefined;
	const root = sourceFieldOf(source, include, fail);
	if (!isObject(fields) || Object.keys(fields).length === 0) {
		fail("it needs at least one field.");
	}
	const { plugins } = isRecordClass(source) ? source.blueprint : source;
	const definition: ViewDefinition = Object.freeze({
		of: source,
		include: include && Object.freeze({ ...include }),
		fields: Object.freeze({ ...(fields as ViewFields) }),
		fromJson: (json: unknown): Json => {
			const view: [string, unknown][] = [];
			for (const [key, { value }] of current().made) {
				const found = value(json);
				if (found !== undefined) view.push([key, found]);
			}
			return Object.freeze(Object.fromEntries(view));
		},
	});
	const build = (): Omit<Built, "marks"> => {
		const names = new Set<string>();
		const made = new Map<string, Made>();
		for (const [key, given] of Object.entries(definition.fields)) {
			made.set(
				key,
				madeField(root, given, names, (reason) => fail(reason, key)),
			);
		}
		const blueprint = blueprintFromProperties(
			plugins,
			Object.fromEntries([...made].map(([key, { field }]) => [key, field])),
		);
		setViewDefinition(blueprint.properties, definition);
		return { made, blueprint };
	};
	const marksNow = (): readonly unknown[] => [
		sensitiveMarksOf(root),
		...Object.values(definition.fields).map((given) => {
			if (typeof given === "string") return undefined;
			return Object.hasOwn(given, "view")
				? (given as NestedView).view.properties
				: sensitiveMarksOf(
						fieldOf((given as ComputedViewField).returns as BlueprintField),
					);
		}),
	];
	let built: Built = { ...build(), marks: marksNow() };
	let version = sensitiveVersion();
	/**
	 * The fields as what is sensitive in the source has them now: a record
	 * over a blueprint of the source may be declared after the view. They stay
	 * the same while nothing the view reads gets a sensitive key.
	 */
	const current = (): Built => {
		const now = sensitiveVersion();
		if (version === now) return built;
		const marks = marksNow();
		if (marks.some((mark, at) => mark !== built.marks[at])) {
			built = { ...build(), marks };
		}
		version = now;
		return built;
	};

	const presentOne = (value: unknown): Json | undefined => {
		if (value === undefined || value === null) return undefined;
		assertSource(value, source, include);
		return definition.fromJson(maskValueOf(root, value));
	};
	const safeParse: AnyBlueprint["safeParse"] = (...given) =>
		current().blueprint.safeParse(...given);
	const view = {
		[Kind]: "blueprint" as const,
		plugins: built.blueprint.plugins,
		get properties() {
			return current().blueprint.properties;
		},
		get schema() {
			return current().blueprint.schema;
		},
		optional: false,
		safeParse,
		join: ((...others: readonly AnyBlueprint[]) =>
			current().blueprint.join(...others)) as AnyBlueprint["join"],
		present: (value: unknown) =>
			Array.isArray(value)
				? Object.freeze(value.map(presentOne))
				: presentOne(value),
	};
	return Object.freeze(
		withParse(withStandard(view, safeParse), safeParse, "blueprint"),
	) as never;
}

/** Throws `InvalidViewValue` unless `value` is what a view over `source` takes. */
function assertSource(
	value: unknown,
	source: ViewSource,
	include: ViewIncludes | undefined,
): void {
	const fail = (reason: string): never => {
		throw new InvalidViewValue({ source: "view", details: { reason } });
	};
	const isOf = (item: unknown, Class: ViewSource): boolean =>
		isRecordClass(Class)
			? item instanceof (Class as AnyRecordClass)
			: typeof item === "object" && item !== null;
	const nameOf = (Class: ViewSource): string =>
		isRecordClass(Class)
			? `an instance of ${(Class as { name: string }).name}`
			: "an object";
	if (include === undefined) {
		if (!isOf(value, source)) fail(`expected ${nameOf(source)}.`);
		return;
	}
	const given = value as Json;
	if (!isOf(given.entity, source)) {
		fail(
			`expected what a read with include gives, with ${nameOf(source)} as its entity.`,
		);
	}
	for (const [name, child] of Object.entries(include)) {
		const found = given[name];
		const right = isRecordClass(child)
			? Array.isArray(found) && found.every((item) => isOf(item, child))
			: typeof found === "number";
		if (!right) {
			fail(
				`expected the include "${name}" to be ${isRecordClass(child) ? `a list of ${nameOf(child)}` : "a number"}.`,
			);
		}
	}
}

/** The field `given` declares over the source `root`. */
function madeField(
	root: BlueprintField,
	given: unknown,
	names: Set<string>,
	fail: (reason: string) => never,
): Made {
	const placeOf = (path: unknown): Place => {
		if (typeof path !== "string" || !PATH.test(path)) {
			return fail(
				`${JSON.stringify(path)} is not a path, such as "$.title" or "$.author.name".`,
			);
		}
		let place: Place = { field: root, lacks: false, masked: false };
		for (const key of pathOf(path)) {
			const next = below(place, key);
			if (Array.isArray(next)) {
				return fail(
					`"${path}" names no key of the source: "${key}" is not one${next.length > 0 ? ` of ${next.map((name) => `"${name}"`).join(", ")}` : ", as nothing is below it"}.`,
				);
			}
			place = next as Place;
		}
		return place;
	};
	const optional = (field: BlueprintField, lacks: boolean): BlueprintField =>
		lacks ? optionalOf(field) : field;

	if (typeof given === "string") {
		const { field, lacks, masked } = placeOf(given);
		const path = pathOf(given);
		return {
			field: optional(
				masked ? maskedFieldOf(field) : jsonFieldOf(field, Masked),
				lacks,
			),
			value: (json) => {
				const found = valueAt(json, path);
				return masked ? maskAll(found) : maskValueOf(field, found);
			},
		};
	}
	if (!isObject(given)) {
		return fail("a field is a path, { view, of } or { run, fn, returns }.");
	}
	const only = (keys: readonly string[]): void => {
		const extra = Object.keys(given).find((key) => !keys.includes(key));
		if (extra !== undefined) {
			fail(`"${extra}" is not one of ${keys.join(", ")}.`);
		}
	};

	if (Object.hasOwn(given, "view")) {
		only(["view", "of"]);
		const { view, of } = given as unknown as NestedView;
		const definition = viewDefinitionOf(view);
		if (definition === undefined || (view as AnyBlueprint).optional) {
			return fail("view is not a view made by viewOf.");
		}
		const { field, lacks, masked } = placeOf(of);
		if (masked) return fail(`"${of}" is sensitive, and has no view.`);
		const list = isBlueprintList(field);
		const item = list ? field.item : field;
		if (
			definition.include !== undefined ||
			!isSameSource(item, definition.of)
		) {
			return fail(`"${of}" does not hold what the view is of.`);
		}
		const path = pathOf(of);
		return {
			field: optional(
				list ? listOf(view) : view,
				lacks || (field as { optional?: boolean }).optional === true,
			),
			value: (json) => {
				const found = valueAt(json, path);
				if (found === undefined || found === null) return undefined;
				return Array.isArray(found)
					? Object.freeze(found.map(definition.fromJson))
					: definition.fromJson(found);
			},
		};
	}

	only(["run", "fn", "args", "params", "returns"]);
	const {
		run,
		fn,
		args = [],
		params,
		returns,
	} = given as unknown as ComputedViewField;
	if (typeof run !== "string" || !NAME.test(run) || names.has(run)) {
		return fail("run must be a name, once in the view.");
	}
	names.add(run);
	if (typeof fn !== "function") return fail("fn must be a function.");
	if (!Array.isArray(args)) return fail("args must be a list.");
	const reads = args.map((arg): ((json: unknown) => unknown) => {
		if (typeof arg === "string" && arg.startsWith("$")) {
			const { field, masked } = placeOf(arg);
			if (masked || holdsSensitive(field)) {
				return fail(
					`"${arg}" is or holds something sensitive, which no function of a view is given.`,
				);
			}
			const path = pathOf(arg);
			return (json) => valueAt(json, path);
		}
		if (isLiteral(arg)) return () => arg.literal;
		if (!isJson(arg) || holdsPath(arg)) {
			return fail("each of args is a path or a JSON value.");
		}
		return () => arg;
	});
	if (params !== undefined && !isBlueprint(params)) {
		return fail("params must be a blueprint.");
	}
	const keys = params && Object.keys(params.properties);
	if (keys && keys.length !== args.length) {
		return fail(
			`params declares ${keys.length} parameter(s), args gives ${args.length}.`,
		);
	}
	const field = fieldOf(returns as BlueprintField);
	if (!isField(field)) {
		return fail("returns must be the field the function gives.");
	}
	const invalid = (reason: string): never => {
		throw new InvalidViewValue({
			source: "view",
			details: { reason: `the function "${run}" ${reason}` },
		});
	};
	return {
		field: jsonFieldOf(field, Masked),
		value: (json) => {
			let values = reads.map((read) => read(json));
			if (params && keys) {
				const parsed = params.safeParse(
					Object.fromEntries(keys.map((key, at) => [key, values[at]])),
				);
				if (parsed.issues) {
					const [first] = parsed.issues;
					return invalid(
						`was given an argument "${first?.path.join(".")}" that ${first?.message}`,
					);
				}
				values = keys.map((key) => (parsed.value as Json)[key]);
			}
			const result: unknown = fn(...values);
			if (typeof (result as { then?: unknown } | null)?.then === "function") {
				return invalid("gave a promise: a view is made at once.");
			}
			return maskValueOf(field, result);
		},
	};
}

/** Whether `field`, a place of the source, is what a view over `of` takes. */
function isSameSource(field: BlueprintField, of: ViewSource): boolean {
	const record = recordFieldOf(field)?.record;
	if (record !== undefined) return record === of;
	return (
		isBlueprint(field) && isBlueprint(of) && field.properties === of.properties
	);
}

/** Whether something sensitive is in the values of `field`, at any depth; each record and blueprint is read once. */
function holdsSensitive(field: BlueprintField): boolean {
	const seen = new Set<object>();
	const holds = (held: BlueprintField): boolean => {
		if (isMarked(held, "sensitive")) return true;
		if (isBlueprintList(held)) return holds(held.item);
		if (isBlueprintVariant(held)) {
			return Object.values(
				held.variants as Record<string, BlueprintField>,
			).some(holds);
		}
		const record = recordFieldOf(held)?.record;
		const blueprint = record?.blueprint ?? held;
		if (!isBlueprint(blueprint) || seen.has(record ?? blueprint)) return false;
		seen.add(record ?? blueprint);
		return (
			sensitiveKeysOf(blueprint).length > 0 ||
			(record !== undefined && sensitiveKeysOfRecord(record).length > 0) ||
			Object.values(blueprint.properties as IBlueprintCollection).some(holds)
		);
	};
	return holds(field);
}
