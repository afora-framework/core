import { filePathOf } from "../blueprint/files";
import { isBlueprint } from "../blueprint/is-blueprint";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintInput,
	IBlueprint,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { guard } from "../exception/guard";
import { frozenJson, type JsonValue } from "../json";
import { isPlainObject } from "../parse/parse";
import type { Issue } from "../parse/types/parse.interface";
import { recordDataOf } from "../record/abstract-record";
import { isMarked } from "../record/marks";
import { MASK, maskValueOf, sensitiveKeysOf } from "../record/mask";
import { sensitivePathOf } from "../record/sensitive";
import type { RecordJson } from "../record/types/record.interface";
import type { AnyEntityClass, EventHandlerContext } from "./event";
import { InvalidEventPayload } from "./exceptions";

/**
 * The payload of an occurrence: frozen JSON, built from the entity as the
 * event was emitted, with the values its blueprint marks sensitive masked.
 */
export type EventPayload = { readonly [key: string]: JsonValue };

/** What the handler of an event with a payload gets next to the entity. */
export interface EventPayloadHandlerContext<
	Properties extends IBlueprintCollection,
> extends EventHandlerContext {
	/** The payload of the occurrence, as it was when the event was emitted. */
	readonly payload: RecordJson<Properties>;
}

/** The payload {@link eventOf} declares an event with, in place of the entity whole. */
export interface EventPayloadOptions<
	Class extends AnyEntityClass,
	Properties extends IBlueprintCollection,
> {
	/** What the payload holds. A consumer validates what it receives with the same blueprint. */
	readonly payload: IBlueprint<Properties>;
	/**
	 * What the payload takes from the entity when the event is emitted: a
	 * function of the entity, or for each key of the payload the key of the
	 * entity it is copied from, or a path inside an object
	 * (`{ city: "address.city" }`). A key without one takes the key of the
	 * entity with its name.
	 */
	readonly from?:
		| ((entity: InstanceType<Class>) => BlueprintInput<Properties>)
		| { readonly [Key in keyof Properties]?: string };
	/** Runs for each occurrence, as the third argument of `eventOf` without a payload. */
	readonly handler?: (
		entity: InstanceType<Class>,
		context: EventPayloadHandlerContext<Properties>,
	) => Promise<void>;
}

/** A payload `eventOf` checked. @internal */
export interface DeclaredPayload {
	readonly blueprint: AnyBlueprint;
	/** As it was given: a function, or the paths of the keys that name one. */
	readonly from:
		| ((entity: object) => unknown)
		| Readonly<Record<string, string>>;
	/** The payload of `entity` now. Throws `InvalidEventPayload`. */
	of(entity: object): EventPayload;
	/**
	 * The payload of an event stored before it had one, from the JSON of its
	 * entity; `undefined` when that does not have what the payload needs.
	 */
	ofStored(entity: JsonValue): EventPayload | undefined;
}

const KEYS = ["payload", "from", "handler"];

/** The path `source` is in an object of `properties`: a key, or keys joined by dots. */
const pathOf = (
	source: string,
	properties: IBlueprintCollection,
): readonly string[] =>
	Object.hasOwn(properties, source) ? [source] : source.split(".");

/** What is at `path` of plain data. */
function valueAt(data: unknown, path: readonly string[]): unknown {
	let current = data;
	for (const segment of path) {
		if (!isPlainObject(current) || !Object.hasOwn(current, segment)) {
			return undefined;
		}
		current = (current as Readonly<Record<string, unknown>>)[segment];
	}
	return current;
}

/**
 * Checks that `path` is one of the entity of `properties`, and that no
 * sensitive value is copied into a key of the payload that would not mask it.
 */
function checkPath(
	key: string,
	path: readonly string[],
	target: BlueprintField,
	entity: IBlueprintCollection,
	entitySensitive: readonly string[],
	invalid: (reason: string) => never,
): void {
	const source = path.join(".");
	let fields = entity;
	let masked = entitySensitive;
	let secret = false;
	let field: BlueprintField | undefined;
	for (const [index, segment] of path.entries()) {
		if (!Object.hasOwn(fields, segment)) {
			invalid(
				`"${key}" is taken from "${source}", which the entity does not have.`,
			);
		}
		field = fields[segment] as BlueprintField;
		secret ||=
			masked.includes(segment) || isMarked(field, "sensitive", { lists: true });
		if (index === path.length - 1) break;
		const record = recordFieldOf(field)?.record;
		const held: AnyBlueprint | undefined =
			record?.blueprint ?? (isBlueprint(field) ? field : undefined);
		if (held === undefined) {
			throw invalid(
				`"${key}" is taken from "${source}", but "${path.slice(0, index + 1).join(".")}" is not an object of named keys.`,
			);
		}
		fields = held.properties;
		masked = [
			...((record as { readonly options?: { sensitive?: string[] } })?.options
				?.sensitive ?? []),
			...sensitiveKeysOf(held),
		];
	}
	if (isMarked(target, "sensitive", { lists: true })) return;
	// The same record or blueprint in both keys masks its own values in both.
	const holdsSecret =
		field !== target && sensitivePathOf(field as AnyBlueprint) !== undefined;
	if (secret || holdsSecret) {
		invalid(
			`"${key}" copies "${source}", which is sensitive, into a key that is not: leave it out, and let the consumer read it by the id of the entity.`,
		);
	}
}

/** `value` without what a `toJSON` masked, at any depth: a mask is no value. */
function withoutMasked(value: JsonValue): JsonValue | undefined {
	if (value === MASK) return undefined;
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) {
		return value.map((item) => withoutMasked(item) ?? null);
	}
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, item]) => {
			const kept = withoutMasked(item);
			return kept === undefined ? [] : [[key, kept]];
		}),
	);
}

/** `InvalidEventPayload` of the event `name` for `issues`, the message from the first. */
function invalidPayload(name: string, issues: readonly Issue[]) {
	const [first] = issues as readonly [Issue, ...Issue[]];
	return new InvalidEventPayload({
		source: name,
		details: Object.defineProperty(
			{ key: first.path.join("."), errors: [first.message] },
			"issues",
			{ value: Object.freeze([...issues]), enumerable: false },
		) as {
			key: string;
			errors: string[];
			readonly issues: readonly Issue[];
		},
	});
}

/** Checks the payload the event `name` of `entityClass` is declared with. @internal */
export function declaredPayloadOf(
	name: string,
	entityClass: AnyEntityClass,
	options: object,
): DeclaredPayload {
	const invalid = (reason: string): never => {
		throw new TypeError(`Invalid payload of event ${name}: ${reason}`);
	};
	const unknown = Object.keys(options).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) {
		invalid(`"${unknown}" is not one of ${KEYS.join(", ")}.`);
	}
	const { payload: blueprint, from = {} } = options as {
		readonly payload?: unknown;
		readonly from?: unknown;
	};
	if (!isBlueprint(blueprint) || blueprint.optional) {
		throw invalid("expected `payload` to be a blueprint that is not optional.");
	}
	const properties = blueprint.properties as IBlueprintCollection;
	const file = filePathOf(properties);
	if (file !== undefined) {
		invalid(`"${file.join(".")}" holds a file, which JSON cannot.`);
	}

	/** Checks what was taken, and gives it as JSON, masked and frozen. */
	const checked = (taken: unknown): EventPayload => {
		const result = blueprint.safeParse(taken);
		if (result.issues) throw invalidPayload(name, result.issues);
		return guard({ layer: ExceptionLayers.Entity, source: name }, () =>
			frozenJson(
				JSON.parse(JSON.stringify(maskValueOf(blueprint, result.value))),
				`The payload of event ${name}`,
				invalid,
			),
		) as EventPayload;
	};

	if (typeof from === "function") {
		const make = from as (entity: object) => unknown;
		const take = (entity: object) =>
			checked(
				guard({ layer: ExceptionLayers.Entity, source: name }, () =>
					make(entity),
				),
			);
		return Object.freeze({
			blueprint,
			from: make,
			of: take,
			ofStored(stored: JsonValue) {
				const data = withoutMasked(stored);
				if (!isPlainObject(data)) return undefined;
				const parsed = (
					entityClass as unknown as {
						safeParse(value: unknown): { readonly value?: object };
					}
				).safeParse(data).value;
				// Without a value that was masked the entity may not build: its
				// plain keys are then all a function can read.
				for (const entity of parsed === undefined ? [data] : [parsed, data]) {
					try {
						return take(entity);
					} catch {}
				}
				return undefined;
			},
		});
	}

	if (!isPlainObject(from)) {
		throw invalid(
			"expected `from` to be a function of the entity, or an object of its keys by key of the payload.",
		);
	}
	const { blueprint: entity, options: declared } = entityClass as unknown as {
		readonly blueprint: AnyBlueprint;
		readonly options: { readonly sensitive: readonly string[] };
	};
	const given = from as Readonly<Record<string, unknown>>;
	for (const [key, source] of Object.entries(given)) {
		if (!Object.hasOwn(properties, key)) {
			invalid(`"from.${key}" is not a key of the payload.`);
		}
		if (typeof source !== "string") {
			invalid(`"from.${key}" must be the key of the entity it is copied from.`);
		}
	}
	const paths = Object.keys(properties).map((key) => {
		const path = pathOf((given[key] as string) ?? key, entity.properties);
		checkPath(
			key,
			path,
			properties[key] as BlueprintField,
			entity.properties,
			[...declared.sensitive, ...sensitiveKeysOf(entity)],
			invalid,
		);
		return [key, path] as const;
	});
	const take = (data: unknown) =>
		checked(
			Object.fromEntries(
				paths.flatMap(([key, path]) => {
					const value = valueAt(data, path);
					return value === undefined ? [] : [[key, value]];
				}),
			),
		);
	return Object.freeze({
		blueprint,
		from: Object.freeze({ ...(given as Record<string, string>) }),
		of: (entity: object) => take(recordDataOf(entity)),
		ofStored(stored: JsonValue) {
			try {
				return take(withoutMasked(stored));
			} catch {
				return undefined;
			}
		},
	});
}
