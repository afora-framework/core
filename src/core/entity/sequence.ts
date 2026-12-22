import { type TInteger, type TOptional, Type } from "typebox";
import { fieldOf } from "../blueprint/callable";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isProperty } from "../property/is-property";
import { recordPropertyLineage } from "../property/lineage";
import { type PropertyClass, propertyOf } from "../property/property";
import type {
	SequenceMark,
	SequenceSettings,
} from "../property/types/property-type.interface";
import { rawTypeOf } from "../schema/schema";
import { EntityClassBrand } from "./event";
import { InvalidSequence } from "./exceptions";

/** What `sequenceOf` takes. */
export interface SequenceOptions {
	/**
	 * The key of the entity its numbers are counted by, as `projectId`: a
	 * required text or number, or an entity (counted by its id). Without it,
	 * they are counted in the whole repository, or in each tenant of one with
	 * a `scope`.
	 */
	readonly per?: string;
}

/**
 * Under this key, a class made by `entityOf` holds its sequences by key, when
 * it has any. @internal
 */
export const EntitySequences: unique symbol = Symbol("entitySequences");

/**
 * A number `repository.create` assigns, counted from 1 inside the value of
 * the key `per` (and inside the tenant, in a repository with a `scope`): the
 * deploys of a project are 1, 2, 3..., and so are those of another one. Only a
 * key of an entity is counted. It reads `undefined` until the entity is
 * created, no input takes it, and neither it nor the key of `per` ever
 * changes. The repository needs a provider with `capabilities.sequences`.
 *
 * @throws {@link InvalidSequence} when the options are not `{ per?: key }`.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
 *
 * class Deploy extends entityOf(
 * 	blueprintOf((ctx) => ({
 * 		projectId: ctx.string,
 * 		number: ctx.sequence({ per: "projectId" }),
 * 	})),
 * 	{ name: "Deploy" },
 * ) {}
 * const Deploys = repositoryOf({ entity: Deploy, actions: ["create"] });
 *
 * (await Deploys.create({ projectId: "site" })).number; // 1
 * (await Deploys.create({ projectId: "site" })).number; // 2
 * (await Deploys.create({ projectId: "docs" })).number; // 1
 * ```
 */
export function sequenceOf(
	options: SequenceOptions = {},
): PropertyClass<TOptional<TInteger>, number> & SequenceMark {
	const fail = (reason: string): never => {
		throw new InvalidSequence({ source: "sequenceOf", details: { reason } });
	};
	if (typeof options !== "object" || options === null) {
		fail('expected { per: key }, e.g. { per: "projectId" }.');
	}
	const { per, ...extra } = options;
	if (Object.keys(extra).length > 0) {
		fail(`it takes "per", not ${Object.keys(extra).join(", ")}.`);
	}
	if (per !== undefined && (typeof per !== "string" || per === "")) {
		fail("expected per to be the name of a key of the entity.");
	}
	const settings: SequenceSettings = Object.freeze(
		per === undefined ? {} : { per },
	);
	const Property = propertyOf({
		name: "sequence",
		schema: Type.Integer({
			minimum: 1,
			maximum: Number.MAX_SAFE_INTEGER,
			readOnly: true,
		}),
		// It has no value until `create` assigns it.
		optional: true,
		default: 1,
	});
	Object.assign(Property.type, { sequence: settings });
	recordPropertyLineage(Property, {
		kind: "factory",
		factory: "sequenceOf",
		args: Object.freeze({ ...settings }),
	});
	return Property as typeof Property & SequenceMark;
}

/** The settings of the sequence `field` holds, if it is one. */
function settingsOf(field: unknown): SequenceSettings | undefined {
	const property = fieldOf(field as BlueprintField);
	return isProperty(property) ? property.type.sequence : undefined;
}

/** Whether `field` holds one text or number, or one entity (stored by its id). */
function countsBy(field: unknown): boolean {
	const record = recordFieldOf(field);
	if (record !== undefined) {
		return !record.optional && EntityClassBrand in record.record;
	}
	const property = fieldOf(field as BlueprintField);
	if (!isProperty(property) || property.type.optional === true) return false;
	const { type } = rawTypeOf(property.type.schema) as {
		readonly type?: unknown;
	};
	return (
		type === undefined ||
		type === "string" ||
		type === "number" ||
		type === "integer"
	);
}

/** The sequences of an entity class by key; `undefined` when it has none. */
export function sequencesOf(
	entityClass: unknown,
): Readonly<Record<string, SequenceSettings>> | undefined {
	return (
		entityClass as {
			readonly [EntitySequences]?: Readonly<Record<string, SequenceSettings>>;
		}
	)[EntitySequences];
}

/** Whether `key` is a sequence of the entities of `entityClass`, or the key one is counted by: neither changes. */
export function isCountedKey(entityClass: unknown, key: string): boolean {
	const sequences = sequencesOf(entityClass);
	return (
		sequences !== undefined &&
		(Object.hasOwn(sequences, key) ||
			Object.values(sequences).some(({ per }) => per === key))
	);
}

/**
 * The sequences the blueprint `properties` of the entity `source` declares,
 * by key, checked; `undefined` when it declares none. Throws
 * `InvalidSequence` for a `per` that is not a key to count by, or that may
 * change, and for a sequence in a list.
 */
export function declaredSequencesOf(
	source: string,
	properties: Readonly<Record<string, unknown>>,
	options: {
		readonly change?: readonly string[];
		readonly sensitive?: readonly string[];
	},
): Readonly<Record<string, SequenceSettings>> | undefined {
	let found: Record<string, SequenceSettings> | undefined;
	const fail = (reason: string): never => {
		throw new InvalidSequence({ source, details: { reason } });
	};
	for (const [key, field] of Object.entries(properties)) {
		if (isBlueprintList(field) && settingsOf(field.item) !== undefined) {
			fail(`"${key}" is a list, and a sequence is one number.`);
		}
		const settings = settingsOf(field);
		if (settings === undefined) continue;
		found ??= {};
		found[key] = settings;
		if (options.change?.includes(key)) {
			fail(
				`"${key}" is assigned by create and never changes: take it out of change.`,
			);
		}
		const { per } = settings;
		if (per === undefined) continue;
		if (!Object.hasOwn(properties, per)) {
			fail(
				`"${key}" is counted per "${per}", which is not a key of its blueprint.`,
			);
		}
		const counted = properties[per];
		if (settingsOf(counted) !== undefined || !countsBy(counted)) {
			fail(
				`"${key}" is counted per "${per}", which must be a required key holding a text, a number or an entity.`,
			);
		}
		if (options.change?.includes(per)) {
			fail(
				`"${key}" is counted per "${per}", which then never changes: take it out of change.`,
			);
		}
		if (
			options.sensitive?.includes(per) ||
			(isProperty(counted) && counted.type.sensitive === true)
		) {
			fail(
				`"${key}" is counted per "${per}", which is sensitive: the store would keep its value with the counter.`,
			);
		}
	}
	return found === undefined ? undefined : Object.freeze(found);
}
