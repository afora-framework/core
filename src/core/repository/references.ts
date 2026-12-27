import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import {
	blueprintOfVariant,
	isBlueprintVariant,
	namedVariantOf,
} from "../blueprint/variant";
import { isEntityClass } from "../entity/entity";
import { isIdValue } from "../entity/id";
import { isEntity } from "../entity/is-entity";
import type { IdValue } from "../entity/types/id.interface";
import { safeParseStored } from "../parse/stored";
import type { RecordDataOptions } from "../record/abstract-record";
import { recordNameOf } from "../record/name";
import type { ExecutionScope } from "../use-case/scope";
import {
	InvalidRepositoryData,
	InvalidRepositoryDeclaration,
	RepositoryEntityNotFound,
	UnstoredEntity,
} from "./exceptions";
import { findState, type RepositoryState } from "./state";
import { callContextOf, callProviderOf } from "./tenant";
import type {
	AnyRepositoryEntity,
	RepositoryData,
} from "./types/repository.interface";
import { upcastRows } from "./upcast";

/**
 * Stores each entity a record holds as its id; throws `UnstoredEntity` for
 * one whose id the database is still to assign.
 */
export const REFERENCES: RecordDataOptions = {
	reference: (record) => {
		if (!isEntity(record)) return undefined;
		const { id } = record as unknown as { readonly id?: IdValue };
		if (id === undefined) {
			const name = recordNameOf(record.constructor);
			throw new UnstoredEntity({
				source: name,
				details: {
					entity: name,
					reason: `A ${name} held by another entity has no id yet: create it first, so the database assigns the id it is stored by.`,
				},
			});
		}
		return id;
	},
};

type Plain = Readonly<Record<string, unknown>>;

function isPlain(value: unknown): value is Plain {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The record class `field` holds, with the blueprint of its properties. */
function recordClassOf(field: BlueprintField | undefined) {
	return recordFieldOf(field)?.record as
		| (AnyRepositoryEntity & {
				readonly blueprint: { readonly properties: IBlueprintCollection };
		  })
		| undefined;
}

/**
 * The entity classes `properties` hold, at any depth: through blueprints,
 * lists, optional records and records that are not entities, stopping at each
 * entity, whose own entities are the concern of its repository.
 */
export function entityClassesOf(
	properties: IBlueprintCollection,
): ReadonlySet<AnyRepositoryEntity> {
	const found = new Set<AnyRepositoryEntity>();
	function visit(field: BlueprintField | undefined): void {
		if (isBlueprintList(field)) {
			visit(field.item);
		} else if (isBlueprint(field)) {
			walk(field.properties);
		} else if (isBlueprintVariant(field)) {
			for (const variant of Object.values(
				field.variants as BlueprintVariants,
			)) {
				visit(variant);
			}
		} else {
			const record = recordClassOf(field);
			if (!record) return;
			if (isEntityClass(record as unknown)) found.add(record);
			else walk(record.blueprint.properties);
		}
	}
	function walk(properties: IBlueprintCollection): void {
		for (const field of Object.values(properties)) visit(field);
	}
	walk(properties);
	return found;
}

/**
 * `data`, the plain value of a record of `properties`, with the value of each
 * entity field (its stored id) replaced by what `visit` gives for the entity
 * class and that value. Records that are not entities are walked into.
 */
function mapReferences(
	properties: IBlueprintCollection,
	data: RepositoryData,
	visit: (entity: AnyRepositoryEntity, value: unknown) => unknown,
): RepositoryData {
	function mapField(
		field: BlueprintField | undefined,
		value: unknown,
	): unknown {
		if (value === undefined || value === null) return value;
		if (isBlueprintList(field)) {
			return Array.isArray(value)
				? Object.freeze(value.map((item) => mapField(field.item, item)))
				: value;
		}
		if (isBlueprint(field)) {
			return isPlain(value) ? mapCollection(field.properties, value) : value;
		}
		if (isBlueprintVariant(field)) {
			// What is stored names its variant with the key. An entity is stored
			// as `{ [key], id }`: its id is what `visit` is given, and what it
			// gives takes the place of the whole, unless it gives the id back.
			const variant = namedVariantOf(field, value);
			if (!variant || !isPlain(value)) return value;
			if (isEntityClass(variant as unknown)) {
				const mapped = visit(variant as AnyRepositoryEntity, value.id);
				return mapped === value.id ? value : mapped;
			}
			return mapCollection(blueprintOfVariant(variant).properties, value);
		}
		const record = recordClassOf(field);
		if (!record) return value;
		if (isEntityClass(record as unknown)) return visit(record, value);
		return isPlain(value)
			? mapCollection(record.blueprint.properties, value)
			: value;
	}
	function mapCollection(
		properties: IBlueprintCollection,
		value: Plain,
	): Plain {
		return Object.freeze(
			Object.fromEntries(
				Object.entries(value).map(([key, item]) => [
					key,
					mapField(properties[key], item),
				]),
			),
		);
	}
	return mapCollection(properties, data);
}

/** The relations of a repository of `entity` named `name`, one for each entity class it holds. */
export function relationsOf(
	name: string,
	entity: AnyRepositoryEntity,
	relations: unknown,
): ReadonlyMap<object, RepositoryState> {
	const invalid = (reason: string): never => {
		throw new InvalidRepositoryDeclaration({
			source: name,
			details: { reason },
		});
	};
	if (relations === undefined) relations = [];
	if (!Array.isArray(relations)) {
		return invalid("Expected relations to be a list of repositories.");
	}

	const related: RepositoryState[] = [];
	for (const relation of relations) {
		const state = findState(relation);
		if (!state) return invalid("Expected relations made by repositoryOf.");
		if (related.some((other) => other.entity === state.entity)) {
			return invalid(`Relation "${recordNameOf(state.entity)}" is duplicated.`);
		}
		if (typeof state.provider.findMany !== "function") {
			return invalid(
				`The provider of "${state.name}" has no "findMany" to load it.`,
			);
		}
		related.push(state);
	}

	const used = new Set<RepositoryState>();
	const map = new Map<object, RepositoryState>();
	for (const target of entityClassesOf(entity.blueprint.properties)) {
		const matches = related.filter(
			(state) =>
				state.entity === target || state.entity.prototype instanceof target,
		);
		const exact = matches.find((state) => state.entity === target);
		if (!exact && matches.length === 0) {
			return invalid(
				`Missing relation: no repository of "${recordNameOf(target)}".`,
			);
		}
		if (!exact && matches.length > 1) {
			return invalid(
				`Relation "${recordNameOf(target)}" matches more than one repository.`,
			);
		}
		const state = (exact ?? matches[0]) as RepositoryState;
		map.set(target, state);
		used.add(state);
	}
	for (const state of related) {
		if (!used.has(state)) {
			return invalid(
				`Relation "${recordNameOf(state.entity)}" is not held by ${recordNameOf(entity)}.`,
			);
		}
	}
	return map;
}

/** The entity of a stored value, whose own references are already instances. */
export function parseEntity(state: RepositoryState, data: RepositoryData) {
	const parsed = safeParseStored(state.entity, data);
	if (parsed.issues) {
		throw new InvalidRepositoryData({
			source: state.name,
			cause: parsed.issues.find((issue) => issue.cause)?.cause,
		});
	}
	return parsed.value as object;
}

/** What one read shares: the entities it loaded, by repository and id. */
export type ReferenceSession = Map<RepositoryState, Map<IdValue, object>>;

/**
 * The stored values of `ids`, in one `findMany`. A soft-deleted or expired
 * entity is still loaded: a reference to it is data (an order keeps its
 * deleted product), not a missing id. One of another tenant, for a scoped
 * repository, is missing.
 */
function loadByIds(
	state: RepositoryState,
	ids: readonly IdValue[],
	scope: ExecutionScope | undefined,
	gone = true,
): Promise<readonly RepositoryData[]> {
	return callProviderOf(state, scope).findMany(callContextOf(state, scope), {
		where: { id: { in: ids } },
		withDeleted: gone,
		withExpired: gone,
	});
}

/** The ids of the entities a value holds, by their class. */
export type HeldIds = ReadonlyMap<AnyRepositoryEntity, ReadonlySet<IdValue>>;

/** The ids of the entities of the keys of `classes` that `data`, a stored value of `state`, holds at any depth. */
export function heldIdsIn(
	state: RepositoryState,
	data: RepositoryData,
	classes: ReadonlyMap<AnyRepositoryEntity, string>,
): HeldIds {
	const held = new Map<AnyRepositoryEntity, Set<IdValue>>();
	mapReferences(state.entity.blueprint.properties, data, (target, value) => {
		if (classes.has(target) && isIdValue(value)) {
			held.set(target, (held.get(target) ?? new Set()).add(value));
		}
		return value;
	});
	return held;
}

/**
 * Whether each entity of `held` but those of `known` is one a read gives, not
 * deleted nor expired, with `value` in the key `keys` gives its class. One batch for each class,
 * and none when there is nothing to read.
 */
export async function everyHeldHas(
	state: RepositoryState,
	held: HeldIds,
	keys: ReadonlyMap<AnyRepositoryEntity, string>,
	value: unknown,
	scope?: ExecutionScope,
	known?: HeldIds,
): Promise<boolean> {
	for (const [target, all] of held) {
		const ids = [...all].filter((id) => !known?.get(target)?.has(id));
		if (ids.length === 0) continue;
		const relation = state.relations.get(target);
		const key = keys.get(target);
		if (!relation || key === undefined) return false;
		const rows = upcastRows(
			relation,
			await loadByIds(relation, ids, scope, false),
		);
		const theirs = new Set(
			rows.filter((row) => row[key] === value).map((row) => row.id),
		);
		if (!ids.every((id) => theirs.has(id))) return false;
	}
	return true;
}

/**
 * Throws `RepositoryEntityNotFound` when `data`, the value of an entity of
 * `state` about to be stored, holds the id of an entity its relation does
 * not hold, read in one batch for each relation, as reads load them (a
 * soft-deleted or expired entity counts as held). The providers of the
 * `scope` of the call, if any, replace those of the relations.
 */
export async function assertReferences(
	state: RepositoryState,
	data: RepositoryData,
	scope?: ExecutionScope,
): Promise<void> {
	if (state.relations.size === 0) return;
	const wanted = new Map<RepositoryState, Set<IdValue>>();
	mapReferences(state.entity.blueprint.properties, data, (target, value) => {
		const relation = state.relations.get(target);
		if (relation && isIdValue(value)) {
			const ids = wanted.get(relation) ?? new Set<IdValue>();
			wanted.set(relation, ids.add(value));
		}
		return value;
	});
	for (const [relation, ids] of wanted) {
		const found = new Set(
			(await loadByIds(relation, [...ids], scope)).map((row) => row.id),
		);
		for (const id of ids) {
			if (found.has(id)) continue;
			throw new RepositoryEntityNotFound({
				source: relation.name,
				details: { id },
			});
		}
	}
}

/**
 * `datas`, the stored values of the entities of `state`, with the id of each
 * entity they hold replaced by the entity, loaded in one batch for each
 * relation. An entity loaded twice in `session` is the same instance. Throws
 * `InvalidRepositoryData`, caused by `RepositoryEntityNotFound`, for an id
 * with no entity. The providers of the `scope` of the call, if any, replace
 * those of the relations.
 */
export async function resolveReferences(
	state: RepositoryState,
	datas: readonly RepositoryData[],
	session: ReferenceSession,
	scope?: ExecutionScope,
): Promise<readonly RepositoryData[]> {
	if (state.relations.size === 0) return datas;
	const { properties } = state.entity.blueprint;

	const wanted = new Map<RepositoryState, Set<IdValue>>();
	for (const data of datas) {
		mapReferences(properties, data, (target, value) => {
			const relation = state.relations.get(target);
			if (relation && isIdValue(value)) {
				const ids = wanted.get(relation) ?? new Set<IdValue>();
				wanted.set(relation, ids.add(value));
			}
			return value;
		});
	}

	for (const [relation, ids] of wanted) {
		const loaded = session.get(relation) ?? new Map<IdValue, object>();
		session.set(relation, loaded);
		const missing = [...ids].filter((id) => !loaded.has(id));
		if (missing.length === 0) continue;

		const found = upcastRows(
			relation,
			await loadByIds(relation, missing, scope),
		);
		const resolved = await resolveReferences(relation, found, session, scope);
		for (const data of resolved) {
			const id = data.id as IdValue;
			if (!loaded.has(id)) loaded.set(id, parseEntity(relation, data));
		}
		for (const id of missing) {
			if (loaded.has(id)) continue;
			throw new InvalidRepositoryData({
				source: state.name,
				cause: new RepositoryEntityNotFound({
					source: relation.name,
					details: { id },
				}),
			});
		}
	}

	return datas.map((data) =>
		mapReferences(properties, data, (target, value) => {
			const relation = state.relations.get(target);
			return relation && isIdValue(value)
				? (session.get(relation)?.get(value) ?? value)
				: value;
		}),
	);
}
