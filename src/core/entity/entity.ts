import type { TSchema } from "typebox";
import { blueprintFromProperties, joinOf } from "../blueprint/blueprint";
import { filePathOf } from "../blueprint/files";
import { isRecordClass } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import {
	appliedFormulasIn,
	eventsWithFormulas,
	storedByFormulas,
	withFormulaConflicts,
} from "../formula/entity";
import { classModelOf } from "../formula/model";
import { formulaPluginsOf, resolveFormulas } from "../formula/resolve";
import type {
	FormulaEntity,
	FormulaEntry,
} from "../formula/types/formula.interface";
import { presented } from "../presentation/presentation";
import { isProperty } from "../property/is-property";
import { markSensitiveKeys } from "../record/mask";
import { isRecordName } from "../record/name";
import { IdentifiedRecord } from "../record/plugin";
import { declareRecord, pluginContextOf } from "../record/record";
import type {
	IRecordPluginCatalog,
	RecordPluginContext,
} from "../record/types/plugin.interface";
import { rawTypeOf } from "../schema/schema";
import type { ISchema } from "../schema/types/schema.interface";
import { Kind } from "../symbols/kind";
import {
	AbstractEntity,
	completeOf,
	ENTITY_IDENTITY_KEYS,
	ENTITY_MEMBERS,
	ENTITY_VERSION_KEY,
	EntityClock,
	type EntityClockSettings,
	EntityComplete,
	EntityFormulaPlan,
	EntityFormulas,
	EntityIdStrategy,
	EntityLifetime,
	EntitySettings,
	EntityUniqueKeys,
	EXPIRES_AT,
	identityKeysOf,
	RESERVED_ENTITY_KEYS,
	SCHEMA_VERSION_KEY,
} from "./abstract-entity";
import { encryptionOf, sensitiveWithEncrypted } from "./encrypted";
import {
	type AnyEntityClass,
	EntityClassBrand,
	EntityEventSettings,
	type EntityEvents,
} from "./event";
import {
	EntityHoldsFile,
	ImmutableEntityKey,
	InvalidEntityExpiry,
	InvalidEntitySchemaVersion,
	InvalidIdStrategy,
	ReservedEntityKey,
} from "./exceptions";
import { isIdStrategy, vouchedIdsOf } from "./id";
import {
	assertOwnSequences,
	declaredSequencesOf,
	EntitySequences,
} from "./sequence";
import { type ValidMakers, validMakersOf } from "./trust";
import type {
	EntityBuilder,
	EntityBuilderSettings,
	EntityDuration,
	EntityFormulasOption,
	EntityOptions,
	ExpiresAtField,
	IEntityIdentity,
} from "./types/entity.interface";
import { VersionIdentity } from "./version";

/**
 * An `entityOf` that gives every entity the `identity` fields, its ids made
 * by `generateId` and its timestamps by `now`, e.g. the `entityOf` of `std`;
 * `options.plugins` picks from the plugins of `plugins`, catalogs made by
 * `recordPluginCatalogOf`.
 */
export function entityBuilderOf<
	Identity extends IEntityIdentity,
	const Catalogs extends readonly IRecordPluginCatalog[] = [],
	Formulas = Record<never, never>,
>(
	settings: EntityBuilderSettings<Identity, Catalogs, Formulas>,
): EntityBuilder<Identity, RecordPluginContext<Catalogs>, Formulas> {
	const {
		identity,
		generateId,
		now,
		expiresAt,
		plugins: catalogs,
		formulas: formulaCatalog,
	} = settings;
	const makesValid = validMakersOf(settings);
	const clock: EntityClockSettings = Object.freeze({
		generateId,
		now,
		makesValid,
	});
	const context = pluginContextOf(catalogs ?? []);
	const formulaContext = formulaCatalog?.context ?? {};

	return ((
		blueprint: AnyBlueprint,
		given: EntityOptions<IBlueprintCollection> &
			EntityFormulasOption<readonly FormulaEntry[], unknown> = {},
	) => {
		const { formulas: entries, ...options } = given;
		const formulas = appliedFormulasIn(
			options.name ?? "entity",
			entries,
			formulaContext,
		);
		const [ownIdentity, ownClock] = withIdStrategy(
			identity as AnyBlueprint,
			clock,
			options,
		);
		const lifetime = lifetimeOf(blueprint, options);
		const complete = completeOf(ownClock, lifetime);
		const expiring = lifetime !== undefined;
		const versioned = options.versioned === true;
		const added = [
			...(versioned ? [ENTITY_VERSION_KEY] : []),
			...(expiring ? [EXPIRES_AT] : []),
		];
		if (expiring && expiresAt === undefined) {
			throw new InvalidEntityExpiry({
				source: options.name ?? "entity",
				details: {
					reason:
						"the entity builder has no expiresAt field, which expires: { after } needs.",
				},
			});
		}
		const schemaVersioned = options.schemaVersion !== undefined;
		checkSchemaOptions(options);
		// Only rows of an entity with a schema version hold the key.
		if (schemaVersioned) added.push(SCHEMA_VERSION_KEY);
		for (const key of Object.keys(blueprint.properties)) {
			if (RESERVED_ENTITY_KEYS.includes(key) || added.includes(key)) {
				throw new ReservedEntityKey({ source: "entity", details: { key } });
			}
		}
		const file = filePathOf(blueprint.properties);
		if (file) {
			throw new EntityHoldsFile({
				source: options.name ?? "entity",
				details: { path: file },
			});
		}
		for (const key of options.change ?? []) {
			if (
				(ENTITY_IDENTITY_KEYS as readonly string[]).includes(key) ||
				added.includes(key)
			) {
				throw new ImmutableEntityKey({ source: "entity", details: { key } });
			}
		}

		const sequences = declaredSequencesOf(
			options.name ?? "entity",
			blueprint.properties,
			options,
		);

		const DeclaredEntity = withFormulaConflicts(formulas, () =>
			declareRecord(
				AbstractEntity,
				joinOf([
					ownIdentity,
					...(versioned ? [VersionIdentity] : []),
					...(expiring
						? [
								blueprintFromProperties([], {
									[EXPIRES_AT]: expiresAt as ExpiresAtField,
								}),
							]
						: []),
					blueprint,
				]),
				{
					...withoutStorage(options),
					...(options.encrypted === undefined
						? {}
						: { sensitive: sensitiveWithEncrypted(options) as never }),
					unique: ["id", ...(options.unique ?? [])],
					...(formulas.length === 0
						? {}
						: {
								plugins: formulaPluginsOf(
									options.name ?? "entity",
									typeof options.plugins === "function"
										? options.plugins(context)
										: (options.plugins ?? []),
									formulas,
								),
							}),
				},
				"entity",
				ENTITY_MEMBERS,
				context,
				[
					...ENTITY_IDENTITY_KEYS,
					...added,
					...(sequences === undefined ? [] : Object.keys(sequences)),
				],
			),
		);
		assertOwnSequences(
			options.name ?? "entity",
			(DeclaredEntity as unknown as AnyRecordClass).blueprint.properties,
			sequences,
		);
		// A value of the blueprint the entity is declared from, outside the
		// entity, is masked the same way.
		markSensitiveKeys(blueprint, sensitiveWithEncrypted(options));
		Object.defineProperty(DeclaredEntity, IdentifiedRecord, { value: true });
		Object.defineProperty(DeclaredEntity, EntityClock, { value: ownClock });
		Object.defineProperty(DeclaredEntity, EntityClassBrand, { value: true });
		if (options.id !== undefined) {
			Object.defineProperty(DeclaredEntity, EntityIdStrategy, {
				value: options.id,
			});
		}
		if (sequences !== undefined) {
			Object.defineProperty(DeclaredEntity, EntitySequences, {
				value: sequences,
			});
		}
		Object.defineProperty(DeclaredEntity, EntityUniqueKeys, {
			value: (
				DeclaredEntity as unknown as AnyRecordClass & {
					readonly options: { readonly unique: readonly string[] };
				}
			).options.unique,
		});

		const encryption = encryptionOf(DeclaredEntity, options, [
			...ENTITY_IDENTITY_KEYS,
			...added,
			...Object.keys(sequences ?? {}),
			...Object.values(sequences ?? {}).flatMap(({ per }) => per ?? []),
		]);
		Object.defineProperty(DeclaredEntity, EntityLifetime, { value: lifetime });
		Object.defineProperty(DeclaredEntity, EntityComplete, { value: complete });
		Object.defineProperty(DeclaredEntity, EntitySettings, {
			value: Object.freeze({
				versioned,
				expires: options.expires,
				schemaVersioned,
				schemaVersion: options.schemaVersion ?? 1,
				upgrade: Object.freeze({ ...options.upgrade }),
				previousNames: Object.freeze([...(options.previousNames ?? [])]),
				...storedByFormulas(formulas),
				...(encryption === undefined ? {} : { encryption }),
			}),
		});

		const events: EntityEvents = Object.freeze({
			onCreate: options.onCreate,
			onUpdate: options.onUpdate,
			onDelete: options.onDelete,
			onRestore: options.onRestore,
			emits: options.emits,
		});
		if (options.presentation !== undefined) {
			presented(DeclaredEntity, options.presentation);
		}
		const identityKeys = identityKeysOf(DeclaredEntity);
		const plan =
			formulas.length === 0
				? undefined
				: resolveFormulas(
						classModelOf(
							options.name ?? "entity",
							DeclaredEntity as unknown as AnyRecordClass,
							identityKeys,
						),
						formulas,
						identityKeys,
					);
		if (plan !== undefined) {
			Object.defineProperty(DeclaredEntity, EntityFormulas, {
				value: Object.freeze([...formulas.map(({ entry }) => entry)]),
			});
			Object.defineProperty(DeclaredEntity, EntityFormulaPlan, { value: plan });
		}
		Object.defineProperty(DeclaredEntity, EntityEventSettings, {
			value:
				plan === undefined
					? events
					: eventsWithFormulas(
							options.name ?? "entity",
							events,
							plan,
							DeclaredEntity as unknown as FormulaEntity,
						),
		});

		return DeclaredEntity;
	}) as unknown as EntityBuilder<
		Identity,
		RecordPluginContext<Catalogs>,
		Formulas
	>;
}

/**
 * The identity and the clock of an entity declared with `options`: those of
 * its builder, or, with an `id` strategy, its property as the `id` of the
 * identity and its `generate` as the maker of ids, vouched for only when the
 * strategy is. Throws `InvalidIdStrategy` for an `id` not made by `idOf`.
 */
function withIdStrategy(
	identity: AnyBlueprint,
	clock: EntityClockSettings,
	options: EntityOptions<IBlueprintCollection>,
): readonly [AnyBlueprint, EntityClockSettings] {
	const { id } = options;
	if (id === undefined) return [identity, clock];
	if (!isIdStrategy(id)) {
		throw new InvalidIdStrategy({
			source: options.name ?? "entity",
			details: { reason: "expected the id option to be made by idOf." },
		});
	}
	const assignedIds = id.generatedBy === "database";
	const vouched = assignedIds ? always : vouchedIdsOf(id);
	const makesValid: ValidMakers = {
		// An id the database assigns is left out until then.
		id: vouched ?? never,
		createdAt: clock.makesValid?.createdAt ?? never,
	};
	return [
		blueprintFromProperties([], {
			...identity.properties,
			id: id.property,
		}) as AnyBlueprint,
		Object.freeze({
			generateId: id.generate,
			...(assignedIds ? { assignedIds } : {}),
			now: clock.now,
			makesValid,
		}),
	];
}

const never = () => false;
const always = () => true;

/** Whether `value` is a class made by `entityOf`, or one extending it. */
export function isEntityClass(
	value: unknown,
): value is AnyRecordClass & AnyEntityClass {
	return isRecordClass(value) && value.prototype instanceof AbstractEntity;
}

/**
 * Whether `Class`, a record or entity class, declares members of its own
 * between itself and the class `recordOf` or `entityOf` made: a method, a
 * getter or a field on a prototype in between (`constructor` aside). An empty
 * subclass, as generated code writes, does not. @internal
 */
export function declaresOwnMembers(Class: object): boolean {
	let current: unknown = Class;
	while (
		typeof current === "function" &&
		!Object.hasOwn(current, EntityClassBrand) &&
		!Object.hasOwn(current, Kind)
	) {
		const prototype = (current as { prototype?: object }).prototype;
		if (
			prototype !== undefined &&
			Reflect.ownKeys(prototype).some((key) => key !== "constructor")
		) {
			return true;
		}
		current = Object.getPrototypeOf(current);
	}
	return false;
}

/**
 * Throws `InvalidEntitySchemaVersion` unless `schemaVersion` is a positive
 * integer, each step of `upgrade` a function reaching a version in
 * `2..schemaVersion`, and each of `previousNames` a record name other than
 * the entity's own.
 */
function checkSchemaOptions(options: EntityOptions<IBlueprintCollection>) {
	const source = options.name ?? "entity";
	const fail = (reason: string): never => {
		throw new InvalidEntitySchemaVersion({ source, details: { reason } });
	};
	const { schemaVersion = 1, upgrade, previousNames } = options;
	if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
		fail("expected schemaVersion to be a positive integer.");
	}
	if (upgrade !== undefined) {
		if (typeof upgrade !== "object" || upgrade === null) {
			fail("expected upgrade to be an object of steps by version.");
		}
		for (const [key, step] of Object.entries(upgrade)) {
			const version = Number(key);
			if (
				!Number.isSafeInteger(version) ||
				version < 2 ||
				version > schemaVersion
			) {
				fail(
					`the upgrade step "${key}" must reach a version from 2 to the schemaVersion (${schemaVersion}).`,
				);
			}
			if (typeof step !== "function") {
				fail(`the upgrade step ${key} is not a function.`);
			}
		}
	}
	if (previousNames !== undefined) {
		if (!Array.isArray(previousNames)) {
			fail("expected previousNames to be a list of names.");
		}
		for (const previous of previousNames as readonly unknown[]) {
			if (!isRecordName(previous) || previous === options.name) {
				fail(
					`"${String(previous)}" cannot be a previous name: expected an identifier other than the name of the entity.`,
				);
			}
		}
	}
}

/** The record options of `options`, without the storage ones of an entity. */
function withoutStorage(
	options: EntityOptions<IBlueprintCollection>,
): EntityOptions<IBlueprintCollection> {
	const {
		versioned: _versioned,
		expires: _expires,
		schemaVersion: _schemaVersion,
		upgrade: _upgrade,
		previousNames: _previousNames,
		encrypted: _encrypted,
		acceptPlain: _acceptPlain,
		presentation: _presentation,
		...rest
	} = options;
	return rest;
}

const DURATION_UNITS: Readonly<Record<keyof EntityDuration, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};

/** Whether `field` holds a date, or a date and time, as an ISO 8601 string. */
function isDateField(field: unknown): boolean {
	if (!isProperty(field)) return false;
	const schema = rawTypeOf(
		(field as { readonly type: { readonly schema: ISchema<TSchema> } }).type
			.schema,
	) as {
		readonly type?: unknown;
		readonly format?: unknown;
	};
	return (
		schema.type === "string" &&
		(schema.format === "date-time" || schema.format === "date")
	);
}

/**
 * The milliseconds of `options.expires.after`, `undefined` without one;
 * throws `InvalidEntityExpiry` for an `expires` that is not a duration of
 * positive numbers, nor `at` a date key of `blueprint`.
 */
function lifetimeOf(
	blueprint: AnyBlueprint,
	options: EntityOptions<IBlueprintCollection>,
): number | undefined {
	const { expires } = options;
	if (expires === undefined) return undefined;
	const fail = (reason: string): never => {
		throw new InvalidEntityExpiry({
			source: options.name ?? "entity",
			details: { reason },
		});
	};
	const plain = (value: unknown): value is Record<string, unknown> =>
		typeof value === "object" && value !== null && !Array.isArray(value);
	if (!plain(expires) || Object.keys(expires).length !== 1)
		return fail("expected { after: duration } or { at: key }.");
	if ("at" in expires) {
		const { at } = expires;
		if (typeof at !== "string" || !Object.hasOwn(blueprint.properties, at))
			return fail(`"${String(at)}" is not a key of the blueprint.`);
		if (!isDateField(blueprint.properties[at]))
			return fail(`"${at}" does not hold a date.`);
		return undefined;
	}
	if (!("after" in expires)) {
		return fail("expected { after: duration } or { at: key }.");
	}
	const { after } = expires as { readonly after: unknown };
	if (!plain(after) || Object.keys(after).length === 0)
		return fail("after must be a non-empty duration, e.g. { days: 400 }.");
	let total = 0;
	for (const [unit, amount] of Object.entries(after)) {
		if (!Object.hasOwn(DURATION_UNITS, unit))
			return fail(
				`"${unit}" is not a unit of a duration (days, hours, minutes, seconds).`,
			);
		if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0)
			return fail(`${unit} must be a positive finite number.`);
		total += amount * DURATION_UNITS[unit as keyof EntityDuration];
	}
	return total;
}
