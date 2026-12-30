import { appendOnlyRefusal, isAppendOnly } from "../audit/append-only";
import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { currentTime } from "../clock";
import {
	assignEntityId,
	assignEntitySequence,
	assignedKeysOf,
	assignsIdsOnInsert,
	EntityClock,
	EntitySettings,
	EntityUniqueKeys,
	identityKeysOf,
	isVersionedEntityClass,
	queueAwaited,
	storeEntityVersion,
} from "../entity/abstract-entity";
import { isEncryptedKey } from "../entity/encrypted";
import { isEntityClass } from "../entity/entity";
import { enqueueLifecycle, moveEntityEvents } from "../entity/event";
import {
	ImmutableEntityKey,
	InvalidEntitySchemaVersion,
} from "../entity/exceptions";
import { isIdValue } from "../entity/id";
import { isEntity } from "../entity/is-entity";
import { sequencesOf } from "../entity/sequence";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import type { IdValue } from "../entity/types/id.interface";
import {
	type EnvironmentDependencies,
	isEnvironment,
	type MergedEnvironment,
} from "../environment/environment";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { guard } from "../exception/guard";
import { formulaPlanOf } from "../formula/entity";
import { withFormulaIndexes } from "../formula/indexes";
import { checkRepositoryRequirements } from "../formula/requirements";
import { resolveLogger, writeLog } from "../logger/logger";
import type { Issue } from "../parse/types/parse.interface";
import { isProperty } from "../property/is-property";
import type { AnyPropertyConstructor } from "../property/types/property-collection.type";
import { recordDataOf, recordFieldDataOf } from "../record/abstract-record";
import { derivedSourcesOf } from "../record/derived-keys";
import { recordNameOf } from "../record/name";
import { withApplicationRuntime } from "../runtime-scope";
import { rawTypeOf } from "../schema/schema";
import { Kind } from "../symbols/kind";
import {
	type ExecutionScope,
	ScopeKey,
	scopedProvider,
} from "../use-case/scope";
import { readAggregate } from "./aggregate";
import {
	assertSearchable,
	holdsAt,
	matchesNothing,
	operatorsOf,
	orderKindOf,
	type ParsedWhere,
	parseWhere,
} from "./conditions";
import { assertVersion, ShowsCurrent } from "./current";
import { decodeCursor, encodeCursor } from "./cursor";
import { assertNotEncrypted, encrypts } from "./encrypted";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryEntity,
	InvalidRepositoryIncrement,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryDeleteRestricted,
	RepositoryEntityNotFound,
	RepositoryIsFrozen,
	RepositoryLimitExceeded,
	UnstoredEntity,
	UnsupportedIdentity,
	UnsupportedSequence,
} from "./exceptions";
import { inMemoryProvider } from "./in-memory";
import { type IncludeReads, including } from "./include";
import {
	assertLocalizedIndexes,
	assertLocalizedQuery,
	baseKeyOf,
	fieldAt,
	languageRefusal,
	localizedPathOf,
} from "./localized-path";
import { markHeld } from "./lock";
import {
	assertWritesMany,
	isManyAction,
	MANY_ACTIONS,
	type ManyAction,
	manyRefusalOf,
	missedMultipleOf,
	readMany,
	type SumRule,
	sumRuleOf,
} from "./many";
import { patchConditionOf, patchRefusalOf, patchSetOf } from "./patch";
import { type PlannedRepository, planQuery } from "./plan";
import { prepareQuery } from "./query";
import {
	assertReferences,
	everyHeldHas,
	type HeldIds,
	heldIdsIn,
	parseEntity,
	REFERENCES,
	relationsOf,
	resolveReferences,
} from "./references";
import {
	askedWordsOf,
	checkSearchIndex,
	excerptsOf,
	searchIndexOf,
} from "./search";
import {
	actionGetters,
	assertScopes,
	assertUnbound,
	assertWritable,
	contextOf,
	declarationOf,
	declareRepository,
	findState,
	frozenRepository,
	type RepositoryParentState,
	type RepositoryState,
	stateOf,
	states,
} from "./state";
import {
	assertTenant,
	callContextOf,
	callProviderOf,
	hasTenant,
	type Tenant,
	tenantOf,
	tenantWhere,
	unfilteredProviderOf,
} from "./tenant";
import type {
	ProviderManyWrite,
	ProviderNumberBounds,
} from "./types/many.interface";
import type {
	LocalizedPathOf,
	ProviderCapabilities,
	ProviderQuery,
	RepositoryIndex,
	RepositoryOrder,
	RepositoryPlan,
	RepositoryQuery,
	RepositoryScans,
} from "./types/query.interface";
import type {
	AnyRepository,
	AnyRepositoryEntity,
	EntityInstanceOf,
	EntityKeyOf,
	IRepositoryProvider,
	ProviderKeyset,
	RepositoryAction,
	RepositoryContext,
	RepositoryData,
	RepositoryParent,
	RepositoryScope,
	RepositoryOf as RepositoryType,
	ScopedRepositoryOf,
} from "./types/repository.interface";
import {
	fullUpcastPlanOf,
	upcast,
	upcastRows,
	withSchemaVersion,
} from "./upcast";
import { holdsHalfPair } from "./values";

/** What `repositoryOf` takes. */
export interface RepositorySettings<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment extends EnvironmentDependencies | undefined,
	Capabilities extends ProviderCapabilities = ProviderCapabilities,
	Scope extends RepositoryScope | undefined = RepositoryScope | undefined,
> {
	/** The entity class whose entities it holds. */
	readonly entity: Entity;
	/** Its methods, e.g. `["findById", "findByEmail", "findManyByName", "create"]`. */
	readonly actions: Actions;
	/** Physically remove rows (default), or retain them with `deletedAt`. */
	readonly deletion?: "hard" | "soft";
	/**
	 * How it reads and writes; a new `inMemoryProvider()` by default. When the
	 * type of its `capabilities.keyset` cannot be `true`, the repository has no
	 * `findCursor`. Only `capabilities` is inferred, so the methods of a
	 * provider written inline keep their parameter types.
	 */
	readonly provider?: IRepositoryProvider<MergedEnvironment<Environment>> & {
		readonly capabilities?: Capabilities;
	};
	/** The environments the provider gets, merged, as `context.env`. */
	readonly environmentDependencies?: Environment;
	/**
	 * The repositories of the entities its entities hold, at any depth, one for
	 * each entity class (or a subclass of it). They are stored by their ids and
	 * loaded when read.
	 */
	readonly relations?: readonly AnyRepository[];
	/**
	 * The parents of its entities, by the key of its entity that holds the id
	 * of the parent, e.g.
	 * `{ moduleId: { repository: Modules, onDelete: "cascade" } }`. Once an
	 * application registers both, the `delete` of the parent repository
	 * deletes its entities with the parent (`"cascade"`, hard or soft as this
	 * repository deletes, and on to their own children), or refuses with
	 * `RepositoryDeleteRestricted` while any is left (`"restrict"`).
	 */
	readonly parents?: Readonly<
		Partial<Record<EntityKeyOf<Entity>, RepositoryParent>>
	>;
	/**
	 * Its access patterns, by name, e.g.
	 * `{ byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" } }`:
	 * a query that matches one reads through it, and the provider gets its
	 * name as `query.index` and every index as `context.indexes`.
	 */
	readonly indexes?: Readonly<
		Record<
			string,
			RepositoryIndex<EntityKeyOf<Entity> | LocalizedPathOf<Entity>>
		>
	>;
	/**
	 * The text keys of its entity a query may search regardless of case and
	 * accents, by `startsWith` and `contains`, e.g. `["name", "email"]`. The
	 * provider keeps the folded value of each one beside it; run
	 * `app.migrate({ mode: "apply" })` when the list grows, to fill those of
	 * the rows stored before.
	 *
	 * @experimental
	 */
	readonly text?: readonly EntityKeyOf<Entity>[];
	/**
	 * What a query only a scan serves does: runs (`"allow"`, the default),
	 * logs `repository-scan` and runs (`"warn"`), or throws
	 * `InvalidRepositoryQuery` (`"reject"`).
	 */
	readonly scans?: RepositoryScans;
	/**
	 * Keeps the rows of each tenant apart: `key` is the required key of the
	 * entity that holds the tenant, and `context` the key of the context of
	 * the call that gives it, e.g.
	 * `{ key: "projectId", context: "projectId" }`. Every read gives only the
	 * rows of the tenant, `create` fills the key, a write of the row of another
	 * tenant throws `TenantMismatch`, and unique keys (but `id`) hold inside
	 * each tenant. A use case depending on the repository must declare the
	 * context key; outside a call the repository throws
	 * `RepositoryScopeRequired`. Needs a provider with `capabilities.scopes`.
	 */
	readonly scope?: Scope & { readonly key: EntityKeyOf<Entity> };
	/**
	 * Whether each of its writes leaves an entry in the audit log of the
	 * application (`applicationOf({ audit: { repository } })`): who changed
	 * what, when, and the values before and after, without those that are
	 * sensitive. Off by default. Without an application to keep the entries,
	 * its writes throw `AuditLogRequired`.
	 *
	 * @experimental
	 */
	readonly audit?: boolean;
}

/**
 * The repository `repositoryOf` gives: a scoped one when it declares a
 * `scope`, and without `findCursor` when its provider cannot read by cursor
 * (`Keyset` is `false`).
 */
type DeclaredRepositoryOf<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment,
	Keyset extends boolean,
	Scope,
> = Scope extends RepositoryScope
	? ScopedRepositoryOf<Entity, Actions, Environment, Keyset, Scope>
	: Keyset extends true
		? RepositoryType<Entity, Actions, Environment>
		: RepositoryType<Entity, Actions, Environment, false>;

/**
 * The id of `data`, the value of an entity given to `action`; throws
 * `UnstoredEntity` when the entity has none yet (its id is assigned by the
 * database, on `create`).
 */
function storedIdOf(
	self: Internal,
	data: RepositoryData,
	action: string,
): IdValue {
	if (data.id !== undefined) return data.id as IdValue;
	const name = recordNameOf(self.context.entity);
	throw new UnstoredEntity({
		source: self.context.name,
		details: {
			entity: name,
			reason: `"${self.context.name}" cannot ${action} a ${name} that has no id yet: create gives it the id the database assigns.`,
		},
	});
}

/**
 * A repository: the base of every class `repositoryOf` makes. Its methods are
 * the actions it was declared with; extend it, through `RepositoryOf`, to add
 * methods, which can use the protected `provider`, `context` and `env`.
 */
export abstract class AbstractRepository<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment,
> {
	get [Kind](): "repository" {
		return "repository";
	}

	/** The entity class whose entities it holds. */
	get entity(): Entity {
		return stateOf(this).entity as Entity;
	}

	/** The methods it was declared with. */
	get actions(): Actions {
		return stateOf(this).actions as unknown as Actions;
	}

	/** How it reads and writes. */
	protected get provider(): IRepositoryProvider<Environment> {
		const state = stateOf(this);
		// That of a scoped repository only reaches the rows of the call's tenant,
		// that of encrypted keys seals them over the provider of the call, and an
		// audited one stores what each write did.
		return (
			state.scope === undefined && state.audit === undefined && !encrypts(state)
				? state.provider
				: callProviderOf(state, executionScopeOf(this))
		) as IRepositoryProvider<Environment>;
	}

	/** What the provider gets with every call. */
	protected get context(): RepositoryContext<Environment> {
		return callContextOf(
			stateOf(this),
			executionScopeOf(this),
		) as RepositoryContext<Environment>;
	}

	/** The variables of its `environmentDependencies`, merged. */
	protected get env(): Environment {
		return contextOf(stateOf(this)).env as Environment;
	}

	/**
	 * The entity of a stored value, with the entities it holds loaded by their
	 * ids; throws `InvalidRepositoryData` when rejected or when one is missing.
	 */
	protected async hydrate(
		data: RepositoryData,
	): Promise<EntityInstanceOf<Entity>> {
		return (await this.hydrateMany([data]))[0] as EntityInstanceOf<Entity>;
	}

	/** The entities of stored values, loading what they hold in one batch. */
	protected async hydrateMany(
		list: readonly RepositoryData[],
	): Promise<EntityInstanceOf<Entity>[]> {
		const state = stateOf(this);
		const scope = executionScopeOf(this);
		const resolved = await resolveReferences(
			state,
			upcastRows(state, list),
			new Map(),
			scope,
		);
		return resolved.map((data) =>
			parseEntity(state, data),
		) as EntityInstanceOf<Entity>[];
	}

	/** The value of `entity` as the provider stores it. */
	protected dataOf(entity: EntityInstanceOf<Entity>): RepositoryData {
		if (!(entity instanceof stateOf(this).entity)) {
			throw new InvalidRepositoryEntity({ source: stateOf(this).name });
		}
		return withSchemaVersion(
			stateOf(this).entity,
			recordDataOf(entity as object, REFERENCES),
		);
	}
}

/** What the call carries to `repository`, when it is the view of a use case. */
function executionScopeOf(repository: object): ExecutionScope | undefined {
	return (repository as { readonly [ScopeKey]?: ExecutionScope })[ScopeKey];
}

/** The tenant of the call `self` is in, for a scoped repository. */
function tenantOfCall(self: object): Tenant | undefined {
	return tenantOf(stateOf(self), executionScopeOf(self));
}

type Method = (
	this: AbstractRepository<never, never, unknown>,
	...args: never[]
) => Promise<unknown>;
type Internal = {
	readonly provider: IRepositoryProvider;
	readonly context: RepositoryContext;
	hydrate(data: RepositoryData): Promise<object>;
	hydrateMany(list: readonly RepositoryData[]): Promise<object[]>;
	dataOf(entity: unknown): RepositoryData;
};

/** `method` run in the layer of repositories, as `this` gives it access to them. */
function action(
	method: (self: Internal, ...args: never[]) => Promise<unknown>,
	writes = false,
): Method {
	return function (this: object, ...args: never[]) {
		const state = stateOf(this);
		const call = () =>
			guard(
				{ layer: ExceptionLayers.Repository, source: state.name },
				async () => {
					assertUnbound(state);
					if (writes) assertWritable(state);
					return method(this as unknown as Internal, ...args);
				},
			);
		// Bound by an application with a `runtime`: the call runs with its services.
		return state.runtime === undefined
			? call()
			: withApplicationRuntime(state.runtime, call);
	} as Method;
}

/** `method` as `action` makes it, for a method that writes. */
const writeAction = (
	method: (self: Internal, ...args: never[]) => Promise<unknown>,
): Method => action(method, true);

/** A value to look up `key` by: a record as its plain value, an entity as its id. */
function queryValueOf(context: RepositoryContext, key: string, value: unknown) {
	const properties = context.entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	return recordFieldDataOf(properties[key], value, REFERENCES);
}

/**
 * For an entity that expires, `withExpired` (`false` by default) and the
 * `now` of its clock; nothing for any other. Throws `InvalidRepositoryQuery`
 * when the provider does not leave expired records out (`capabilities.expiry`).
 */
function expiryOf(
	self: Internal,
	withExpired: boolean | undefined,
): Pick<ProviderQuery, "withExpired" | "now"> {
	const { context, provider } = self;
	if (context.expiry === undefined) return {};
	if (provider.capabilities?.expiry !== true) {
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: {
				reason:
					"The provider does not leave expired records out (capabilities.expiry), which an entity with expires needs.",
			},
		});
	}
	const clock = (
		context.entity as unknown as { readonly [EntityClock]: { now(): string } }
	)[EntityClock];
	return { withExpired: withExpired ?? false, now: clock.now() };
}

/**
 * `where` with the condition of the tenant of the call, for a scoped
 * repository; one that asks for another tenant matches nothing.
 */
function ownWhere(
	self: Internal,
	where: RepositoryQuery["where"],
): RepositoryQuery["where"] {
	const tenant = tenantOfCall(self);
	if (tenant === undefined) return where;
	return (
		tenantWhere(self.context.entity, where, tenant) ?? {
			...where,
			[tenant.key]: undefined,
		}
	);
}

/** `unscopedQueryOf`, narrowed to the tenant of the call for a scoped repository. */
function queryOf(self: Internal, query: unknown): ProviderQuery {
	const prepared = unscopedQueryOf(self, query);
	if (stateOf(self).scope === undefined) return prepared;
	return { ...prepared, where: ownWhere(self, prepared.where) };
}

/**
 * A query validated and normalized for the provider: records as plain data,
 * entities as ids (also inside `in`), `withDeleted` set by the policy, and,
 * for an entity that expires, `withExpired` and `now`.
 */
function unscopedQueryOf(self: Internal, query: unknown): ProviderQuery {
	const prepared = prepareQuery(self.context, query, (key, value) =>
		queryValueOf(self.context, key, value),
	);
	assertLocalizedQuery(
		self.context.name,
		self.context.entity,
		self.provider,
		prepared,
	);
	return {
		...prepared,
		withDeleted: prepared.withDeleted ?? stateOf(self).deletion === "hard",
		...expiryOf(self, prepared.withExpired),
	};
}

/**
 * Whether no entity can match `where`, as when it gives a key a missing value
 * (`undefined` or `null`): the provider is not asked.
 */
const isImpossible = (self: Internal, where: RepositoryQuery["where"]) =>
	matchesNothing(parseWhere(self.context.entity, where));

/**
 * The stored row of `id`, for a write given an id; `undefined` when there is
 * none. Throws `TenantMismatch` for the row of another tenant, which the read
 * does not leave out: a write must say so, not answer that it is not found.
 */
async function rowToWrite(
	self: Internal,
	id: IdValue,
	options: Pick<ProviderQuery, "withDeleted" | "withExpired"> = {},
): Promise<RepositoryData | undefined> {
	const { context } = self;
	const state = stateOf(self);
	const query = { ...unscopedQueryOf(self, { where: { id } }), ...options };
	if (state.scope === undefined) return self.provider.findOne(context, query);
	const row = await unfilteredProviderOf(state, executionScopeOf(self)).findOne(
		context,
		query,
	);
	if (row !== undefined) assertTenant(context.name, tenantOfCall(self), row);
	return row;
}

/**
 * Throws, for a scoped repository, when the row stored as `id`, deleted or
 * expired too, is not of the tenant of the call, or there is none. The
 * provider checks it again in its write: this one is for a write that does
 * something else first, as a delete does with the children.
 */
async function assertStoredTenant(self: Internal, id: IdValue): Promise<void> {
	if (stateOf(self).scope === undefined) return;
	const row = await rowToWrite(self, id, {
		withDeleted: true,
		...(self.context.expiry === undefined ? {} : { withExpired: true }),
	});
	if (row === undefined) {
		throw new RepositoryEntityNotFound({
			source: self.context.name,
			details: { id },
		});
	}
}

/**
 * The query of `findBy<Key>` and `findManyBy<Key>`: equality on `key` with
 * one value. `undefined` when the value is missing (`undefined` or `null`),
 * which matches no entity; throws `InvalidRepositoryQuery` for `{ in }`, which
 * only the queries take.
 */
function oneValue(
	self: Internal,
	key: string,
	value: unknown,
): ProviderQuery | undefined {
	const query = unscopedQueryOf(self, { where: { [key]: value } });
	const asked = parseWhere(self.context.entity, query.where).all.get(key);
	if (asked === undefined || asked.kind === "nothing") return undefined;
	if (asked.kind !== "equal") {
		throw new InvalidRepositoryQuery({
			source: self.context.name,
			details: {
				reason: `"${key}" takes one value, not ${asked.kind === "in" ? "{ in }: use findMany for a membership" : `${asked.kind === "not" ? "{ not }" : "a range"}: use findMany`}.`,
			},
		});
	}
	if (stateOf(self).scope === undefined) return query;
	const where = ownWhere(self, query.where);
	return isImpossible(self, where) ? undefined : { ...query, where };
}

/**
 * Throws `InvalidRepositoryQuery` when `where` uses an operator the provider
 * does not serve (`capabilities.operators`), before anything is read.
 */
function assertOperators(
	source: string,
	{ capabilities }: IRepositoryProvider,
	where: ParsedWhere,
): void {
	const served = capabilities?.operators ?? [];
	const refused = [...operatorsOf(where)].filter(
		(operator) => !served.includes(operator),
	);
	if (refused.length === 0) return;
	throw new InvalidRepositoryQuery({
		source,
		details: {
			reason: `The provider does not serve ${refused.map((name) => `"${name}"`).join(", ")} (capabilities.operators).`,
		},
	});
}

/** What the planner reads of `context`, whose rows `provider` keeps. */
const plannedOf = (
	{ unique, indexes }: RepositoryContext,
	{ capabilities }: IRepositoryProvider,
): PlannedRepository => ({
	unique,
	...(indexes === undefined ? {} : { indexes }),
	...(capabilities?.indexedOperators === true
		? { ranges: capabilities.indexes === false ? "none" : "indexed" }
		: {}),
});

/**
 * `query` with the index that serves it, after the scan policy: a scan logs
 * `repository-scan` with `scans: "warn"`, and throws `InvalidRepositoryQuery`
 * (reason `scan`) with `"reject"`, before the provider is called.
 */
function planned<Query extends RepositoryQuery>(
	self: Internal,
	method: string,
	query: Query,
	orderBy: RepositoryQuery["orderBy"] = query.orderBy,
): Query & ProviderQuery {
	const state = stateOf(self);
	const where = parseWhere(self.context.entity, query.where);
	// The orders of a cursor come apart from the query it is given as.
	assertLocalizedQuery(state.name, self.context.entity, self.provider, {
		orderBy: orderBy ?? [],
	});
	assertOperators(state.name, self.provider, where);
	assertSearchable(state.name, state.text, where);
	const plan = planQuery(plannedOf(self.context, self.provider), {
		where,
		orderBy,
	});
	if (plan.access === "scan" && state.scans !== "allow") {
		const fields = {
			repository: state.name,
			method,
			where: Object.keys(query.where ?? {}),
			orderBy: (orderBy ?? []).map(({ key }) => key),
		};
		if (state.scans === "reject") {
			throw new InvalidRepositoryQuery({
				source: state.name,
				details: {
					reason: `"${method}" matches no index of ${state.name} and would read every row (scans: "reject").`,
					scan: true,
					...fields,
				} as { reason: string },
			});
		}
		const scope = executionScopeOf(self);
		writeLog(
			resolveLogger(scope?.logger ?? state.logger, undefined),
			"warn",
			"repository-scan",
			fields,
		);
	}
	return plan.index === undefined ? query : { ...query, index: plan.index };
}

/** `action` for a method that gives entities: it takes `include` in its options. */
const reading = (
	method: (self: Internal, ...args: never[]) => Promise<unknown>,
): Method => action(including(method, INCLUDE_READS));

const INCLUDE_READS: IncludeReads = {
	queryOf: (child, query) => queryOf(child as Internal, query),
	planned: (child, method, query) => planned(child as Internal, method, query),
	isImpossible: (child, where) => isImpossible(child as Internal, where),
	viewOf,
};

/**
 * What the options of `findBy<Key>` add to its query: `lock`, refused where
 * it would hold nothing (no transaction of a command, or a provider without
 * `capabilities.locks`). A number is no option: `ids.map(users.findById)`
 * gives the index.
 */
function lockOf(
	self: Internal,
	method: string,
	options: unknown,
): Pick<ProviderQuery, "lock"> {
	if (options === undefined || typeof options === "number") return {};
	const refuse = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: self.context.name,
			details: { reason: `"${method}" ${reason}` },
		});
	};
	if (
		!isPlainObject(options) ||
		Object.keys(options).some((key) => key !== "lock") ||
		(options.lock !== undefined && typeof options.lock !== "boolean")
	)
		return refuse("takes { lock: true } as its options.");
	if (options.lock !== true) return {};
	if (self.provider.capabilities?.locks !== true)
		return invalid(
			self.context.name,
			`"${method}" cannot lock: the provider does not hold a row until the transaction ends (capabilities.locks).`,
		);
	if (!executionScopeOf(self)?.providers.has(stateOf(self).provider))
		return refuse(
			"with lock needs a transaction: run the use case in a command with transaction: true. An override that calls super from an arrow function reads outside it (docs/repositories.md#lock-a-row).",
		);
	return { lock: true };
}

const findBy = (key: string): Method =>
	reading(async (self, value: unknown, options: unknown) => {
		const lock = lockOf(self, `findBy${capitalize(key)}`, options);
		const query = oneValue(self, key, value);
		if (query === undefined) return undefined;
		const data = await self.provider.findOne(self.context, {
			...query,
			...lock,
		});
		if (data === undefined) return undefined;
		const entity = await self.hydrate(data);
		if (lock.lock)
			markHeld(
				entity,
				scopedProvider(executionScopeOf(self), stateOf(self).provider),
			);
		return entity;
	});

const findManyBy = (key: string): Method =>
	reading(async (self, value: unknown) => {
		const query = oneValue(self, key, value);
		if (query === undefined) return [];
		return self.hydrateMany(
			await self.provider.findMany(
				self.context,
				planned(self, `findManyBy${capitalize(key)}`, query),
			),
		);
	});

const findMany = reading(async (self, query: unknown) => {
	const prepared = planned(self, "findMany", queryOf(self, query));
	if (isImpossible(self, prepared.where)) return [];
	return self.hydrateMany(await self.provider.findMany(self.context, prepared));
});

const exists = action(async (self, query: unknown) => {
	const prepared = planned(self, "exists", queryOf(self, query));
	if (isImpossible(self, prepared.where)) return false;
	return (await self.provider.findOne(self.context, prepared)) !== undefined;
});

/** The options of a query `explain` takes: those of `findMany` and of `findCursor`. */
const EXPLAIN_OPTIONS = [
	"where",
	"orderBy",
	"limit",
	"offset",
	"withDeleted",
	"after",
];

const explain = action(
	async (self, query: unknown = {}): Promise<RepositoryPlan> => {
		// It reads nothing, so it needs no tenant: only the key, as reads match it.
		const state = stateOf(self);
		const context = contextOf(state);
		const prepared = prepareQuery(
			context,
			query,
			(key, value) => queryValueOf(context, key, value),
			EXPLAIN_OPTIONS,
		);
		const where = parseWhere(context.entity, prepared.where);
		// What a provider made as an application starts serves is not known before.
		if (state.provider.capabilities !== undefined) {
			assertLocalizedQuery(
				state.name,
				context.entity,
				state.provider,
				prepared,
			);
			assertOperators(state.name, state.provider, where);
		}
		assertSearchable(state.name, state.text, where);
		const { scope } = state;
		const all =
			scope === undefined
				? where.all
				: new Map(where.all).set(scope.key, { kind: "equal", value: "" });
		return planQuery(plannedOf(context, state.provider), {
			...prepared,
			where: { ...where, all },
		});
	},
);

const findPage = reading(async (self, query: unknown) => {
	const {
		orderBy,
		where,
		withDeleted,
		withExpired,
		now,
		limit = 20,
		offset = 0,
		index,
	} = planned(self, "findPage", queryOf(self, query));
	if (isImpossible(self, where)) return { items: [], total: 0, limit, offset };
	const expiry = withExpired === undefined ? {} : { withExpired, now };
	const [rows, total] = await Promise.all([
		self.provider.findMany(self.context, {
			where,
			orderBy,
			withDeleted,
			...expiry,
			limit,
			offset,
			...(index === undefined ? {} : { index }),
		}),
		self.provider.count(self.context, {
			where,
			withDeleted,
			...expiry,
			...(index === undefined ? {} : { index }),
		}),
	]);
	return { items: await self.hydrateMany(rows), total, limit, offset };
});

/** The options of the query of `findCursor`. */
const CURSOR_OPTIONS = [
	"where",
	"orderBy",
	"limit",
	"withDeleted",
	"withExpired",
	"after",
];

/** A cursor query validated once, to read any number of its pages. */
interface CursorRead {
	readonly where: RepositoryQuery["where"];
	readonly orderBy: readonly RepositoryOrder[];
	readonly withDeleted: boolean;
	readonly withExpired: boolean | undefined;
	readonly limit: number;
	/** The declared index that serves the query, if one does. */
	readonly index?: string;
}

/**
 * The query of `findCursor` validated and normalized for the provider, the
 * `id` added as its last order; throws `InvalidRepositoryQuery` when invalid
 * or when the provider does not read by cursor.
 */
function cursorReadOf(self: Internal, query: unknown): CursorRead {
	const { context } = self;
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: { reason },
		});
	};
	const prepared = prepareQuery(
		context,
		query,
		(key, value) => queryValueOf(context, key, value),
		CURSOR_OPTIONS,
	);
	const { limit = 20 } = prepared;
	const where = ownWhere(self, prepared.where);
	if (limit < 1) fail("Expected a positive integer for limit.");
	const withDeleted = prepared.withDeleted ?? stateOf(self).deletion === "hard";
	// The id breaks ties, so every row has one position in the order.
	const declared = prepared.orderBy ?? [];
	const orderBy = declared.some(({ key }) => key === "id")
		? declared
		: [...declared, { key: "id", direction: "asc" as const }];
	for (const { key } of orderBy) {
		// A cursor carries the values of its order keys, readable by whoever has it.
		if (
			context.entity.options.sensitive.includes(baseKeyOf(context.entity, key))
		)
			fail(`"${key}" is sensitive and cannot order a cursor.`);
	}
	if (self.provider.capabilities?.keyset !== true)
		fail("The provider does not read by cursor (capabilities.keyset).");
	const { index } = planned(self, "findCursor", { where }, declared);
	// Checks the provider leaves expired records out, before any page is read.
	expiryOf(self, prepared.withExpired);
	return {
		where,
		orderBy,
		withDeleted,
		withExpired: prepared.withExpired,
		limit,
		...(index === undefined ? {} : { index }),
	};
}

/**
 * The page of `read` after the cursor `after` (the first one when
 * `undefined`). One that is `own`, made by the page before in the same walk,
 * holds what the store gave and is not checked by type.
 */
async function readCursor(
	self: Internal,
	read: CursorRead,
	after: unknown,
	own = false,
) {
	const { context } = self;
	const { where, orderBy, withDeleted, limit, index } = read;
	if (isImpossible(self, where)) return { items: [], limit, next: undefined };
	const rows = await self.provider.findMany(context, {
		where,
		orderBy,
		withDeleted,
		// Read per page, so a long walk sees records expire as the clock moves.
		...expiryOf(self, read.withExpired),
		limit: limit + 1,
		...(index === undefined ? {} : { index }),
		...(after === undefined
			? {}
			: {
					after: decodeCursor(
						context.name,
						orderBy,
						after,
						(key, value) => own || holdsAt(context.entity, key, value),
					),
				}),
	});
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		items: await self.hydrateMany(page),
		limit,
		next:
			rows.length > limit && last !== undefined
				? encodeCursor(orderBy, last)
				: undefined,
	};
}

const findCursor = reading(async (self, query: unknown = {}) =>
	readCursor(
		self,
		cursorReadOf(self, query),
		(query as { readonly after?: unknown }).after,
	),
);

/** Whether the walk must stop, by the `until` of `forEachPage`. */
function stopperOf(source: string, until: unknown): () => boolean {
	if (until === undefined) return () => false;
	if (typeof until === "function") return () => Boolean(until());
	const deadline =
		until instanceof Date
			? until.getTime()
			: typeof until === "number"
				? until
				: Number.NaN;
	if (Number.isNaN(deadline)) {
		throw new InvalidRepositoryQuery({
			source,
			details: {
				reason:
					"Expected until to be a Date, epoch milliseconds or a function.",
			},
		});
	}
	return () => currentTime() >= deadline;
}

const forEachPage = action(
	async (self, query: unknown, fn: unknown, options: unknown) => {
		const { context } = self;
		if (typeof fn !== "function") {
			throw new InvalidRepositoryQuery({
				source: context.name,
				details: { reason: "Expected a function to run on each page." },
			});
		}
		const read = cursorReadOf(self, query ?? {});
		const stop = stopperOf(
			context.name,
			(options as { readonly until?: unknown } | undefined)?.until,
		);
		let after = (query as { readonly after?: string } | undefined)?.after;
		let pages = 0;
		let items = 0;
		// `until` is checked before each page, never while one runs.
		while (!stop()) {
			const page = await readCursor(self, read, after, pages > 0);
			// Only the last page can be empty: nothing left after `after`.
			if (page.items.length > 0) {
				await fn(page.items, { index: pages, next: page.next });
				pages += 1;
				items += page.items.length;
			}
			if (page.next === undefined) return { done: true, pages, items };
			after = page.next;
		}
		return { done: false, next: after, pages, items };
	},
);

/**
 * `input`, what an entity is made from, with the key of the scope filled
 * with the tenant of the call when it is absent.
 */
function withTenant(self: Internal, input: unknown): unknown {
	const tenant = tenantOfCall(self);
	if (tenant === undefined || !isPlainObject(input)) return input;
	const prototype = Object.getPrototypeOf(input);
	// A record gives its keys by getters, which a copy would lose.
	if (prototype !== Object.prototype && prototype !== null) return input;
	return input[tenant.key] === undefined
		? { ...input, [tenant.key]: tenant.value }
		: input;
}

const create = writeAction(async (self, input: unknown) => {
	const { entity: Entity } = self.context;
	const entity =
		input instanceof Entity
			? input
			: new (Entity as unknown as new (value: unknown) => object)(
					withTenant(self, input),
				);
	const data = self.dataOf(entity);
	assertTenant(self.context.name, tenantOfCall(self), data);
	assertWellFormed(self.context.name, data);
	const numbered = self.context.sequences !== undefined;
	if (numbered) assertUnnumbered(self, data);
	await referencesExist(self, data);
	if (!assignsIdsOnInsert(Entity)) {
		const stored = await self.provider.insert(self.context, data);
		if (numbered) {
			assignSequences(self, entity, stored);
			queueAwaited(entity);
		}
		return entity;
	}
	if (data.id !== undefined) rejectGivenId(self, data.id as IdValue);
	// The database assigns the id: the row goes without one, and the entity
	// gets the one it gave, before anything reads its events.
	assertGeneratedIds(self.context.name, Entity, self.provider);
	const { id: _id, ...row } = data;
	const result = await self.provider.insert(self.context, row);
	const id = (result as { readonly id?: unknown } | undefined)?.id;
	if (!isIdValue(id)) {
		throw new UnsupportedIdentity({
			source: self.context.name,
			details: {
				entity: recordNameOf(Entity),
				reason: `The provider inserted ${recordNameOf(Entity)} and gave no id for it: an insert of an entity whose ids the database assigns gives { id }.`,
			},
		});
	}
	if (numbered) assignSequences(self, entity, result);
	try {
		assignEntityId(entity, id);
	} catch (cause) {
		throw new UnsupportedIdentity({
			source: self.context.name,
			details: {
				entity: recordNameOf(Entity),
				reason: `The provider inserted ${recordNameOf(Entity)} and gave the id ${String(id)}, which its id property rejects.`,
			},
			cause,
		});
	}
	return entity;
});

function unsupportedSequence(
	source: string,
	entity: unknown,
	reason: string,
	cause?: unknown,
): never {
	throw new UnsupportedSequence({
		source,
		details: { entity: recordNameOf(entity as object), reason },
		...(cause === undefined ? {} : { cause }),
	});
}

/**
 * Throws `UnsupportedSequence` when `data`, a new entity, already holds a
 * number of a sequence, which only the provider assigns, or when the
 * provider does not.
 */
function assertUnnumbered(self: Internal, data: RepositoryData): void {
	const { entity, name, sequences = {} } = self.context;
	for (const key of Object.keys(sequences)) {
		if (data[key] === undefined) continue;
		unsupportedSequence(
			name,
			entity,
			`"${key}" of ${recordNameOf(entity)} is a sequence, whose numbers create assigns: a new ${recordNameOf(entity)} is created without one, and ${JSON.stringify(data[key])} was given.`,
		);
	}
	assertSequences(name, entity, self.provider);
}

/** Sets on `entity`, just inserted, the numbers its provider assigned (`stored.sequences`). */
function assignSequences(
	self: Internal,
	entity: object,
	stored: unknown,
): void {
	const { context } = self;
	const numbers = (
		stored as
			| { readonly sequences?: Readonly<Record<string, unknown>> }
			| undefined
	)?.sequences;
	const name = recordNameOf(context.entity);
	for (const key of Object.keys(context.sequences ?? {})) {
		const number = numbers?.[key];
		if (number === undefined) {
			unsupportedSequence(
				context.name,
				context.entity,
				`The provider inserted ${name} and gave no number for "${key}": an insert of an entity with sequences gives { id, sequences }.`,
			);
		}
		try {
			assignEntitySequence(entity, key, number);
		} catch (cause) {
			unsupportedSequence(
				context.name,
				context.entity,
				`The provider inserted ${name} and gave ${String(number)} for "${key}", which is not a positive integer.`,
				cause,
			);
		}
	}
}

/**
 * Throws `UnsupportedSequence` when `entity` has sequences and `provider`
 * does not assign their numbers (`capabilities.sequences`). @internal
 */
export function assertSequences(
	source: string,
	entity: unknown,
	provider: IRepositoryProvider,
): void {
	const sequences = sequencesOf(entity);
	if (sequences === undefined || provider.capabilities?.sequences === true) {
		return;
	}
	const keys = Object.keys(sequences).map((key) => `"${key}"`);
	unsupportedSequence(
		source,
		entity,
		`${keys.join(", ")} of ${recordNameOf(entity as object)} is a sequence, and the provider does not assign its numbers atomically (capabilities.sequences).`,
	);
}

/**
 * Throws `ImmutableEntityKey` when `data`, about to be stored by an update,
 * changes a sequence of the stored row or the key it is counted by, as an
 * entity built again from an input could. A key once stored never changes, so
 * the read before the write misses nothing.
 */
async function assertNumbers(
	self: Internal,
	data: RepositoryData,
): Promise<void> {
	const { entity, expiry, sequences = {} } = self.context;
	const row = await rowToWrite(self, data.id as IdValue, {
		withDeleted: true,
		...(expiry === undefined ? {} : { withExpired: true }),
	});
	// The write says that there is none.
	if (row === undefined) return;
	const [stored] = upcastRows(stateOf(self), [row]) as [RepositoryData];
	for (const [key, { per }] of Object.entries(sequences)) {
		for (const fixed of per === undefined ? [key] : [key, per]) {
			if ((stored[fixed] ?? undefined) === (data[fixed] ?? undefined)) continue;
			throw new ImmutableEntityKey({
				source: recordNameOf(entity),
				details: { key: fixed },
			});
		}
	}
}

/**
 * Throws `UnsupportedIdentity` for `id`, given for a new entity whose ids
 * the database assigns: a row inserted with its own id would leave the
 * sequence of the database behind (the next ids it gives would clash), and
 * an identity column `GENERATED ALWAYS` refuses it.
 */
function rejectGivenId(self: Internal, id: IdValue): never {
	const name = recordNameOf(self.context.entity);
	throw new UnsupportedIdentity({
		source: self.context.name,
		details: {
			entity: name,
			reason: `The ids of ${name} are assigned by the database (Serial): a new ${name} is created without one, and ${JSON.stringify(id)} was given.`,
		},
	});
}

/**
 * Throws `UnsupportedIdentity` when the ids of `entity` are assigned by the
 * database (`Serial`) and `provider` does not assign them
 * (`capabilities.generatedIds`). @internal
 */
export function assertGeneratedIds(
	source: string,
	entity: unknown,
	provider: IRepositoryProvider,
): void {
	if (
		!assignsIdsOnInsert(entity) ||
		provider.capabilities?.generatedIds === true
	)
		return;
	const name = recordNameOf(entity as object);
	throw new UnsupportedIdentity({
		source,
		details: {
			entity: name,
			reason: `The ids of ${name} are assigned by the database (Serial), and the provider does not assign ids (capabilities.generatedIds).`,
		},
	});
}

/**
 * Throws `RepositoryEntityNotFound` when `data`, about to be stored, holds
 * the id of an entity its relation does not hold: a reference is stored as
 * an id, which every read of the record would then fail to load.
 */
function referencesExist(self: Internal, data: RepositoryData): Promise<void> {
	return assertReferences(stateOf(self), data, executionScopeOf(self));
}

/** The ids of the entities of the keys of `classes` that `entity`, one of `repository`, holds under `keys`, at any depth. @internal */
export function heldIdsOf(
	repository: object,
	entity: object,
	keys: readonly string[],
	classes: ReadonlyMap<AnyRepositoryEntity, string>,
): HeldIds {
	const state = stateOf(repository);
	const context = contextOf(state);
	const values = entity as Readonly<Record<string, unknown>>;
	return heldIdsIn(
		state,
		Object.fromEntries(
			keys.map((key) => [key, queryValueOf(context, key, values[key])]),
		) as RepositoryData,
		classes,
	);
}

/** `everyHeldHas`, in the call `repository` is bound to. @internal */
export function everyHeldIs(
	repository: object,
	held: HeldIds,
	keys: ReadonlyMap<AnyRepositoryEntity, string>,
	value: unknown,
	known?: HeldIds,
): Promise<boolean> {
	return everyHeldHas(
		stateOf(repository),
		held,
		keys,
		value,
		(repository as { readonly [ScopeKey]?: ExecutionScope })[ScopeKey],
		known,
	);
}

/** The current date and time, by the clock of the entity class of `context`. */
function nowOf(context: RepositoryContext): string {
	return (
		context.entity as unknown as {
			readonly [EntityClock]: { now(): string };
		}
	)[EntityClock].now();
}

/**
 * Throws `InvalidRepositoryDeclaration` when the entity is versioned and the
 * provider does not check versions. Checked on each write, not when declared,
 * as a provider may only be known once an application starts.
 */
function assertVersioning(self: Internal): void {
	if (self.provider.capabilities?.versioning === true) return;
	invalid(
		self.context.name,
		`${recordNameOf(self.context.entity)} is versioned, and the provider does not check versions (capabilities.versioning).`,
	);
}

/**
 * Stores `data`, the new value of a stored entity. For a versioned entity,
 * only when the stored `version` is still the one of `data`, writing the
 * next one. Gives what it stored.
 */
async function write(
	self: Internal,
	data: RepositoryData,
): Promise<RepositoryData> {
	if (!isVersionedEntityClass(self.context.entity)) {
		await self.provider.update(self.context, data);
		return data;
	}
	assertVersioning(self);
	const expected = data.version as number;
	const next = { ...data, version: expected + 1 };
	await self.provider.update(self.context, next, {
		expectedVersion: expected,
	});
	return next;
}

/** `entity` stored as `data` says; its version moves to the one written. */
async function writeEntity(
	self: Internal,
	entity: unknown,
	action = "update",
): Promise<void> {
	const data = self.dataOf(entity);
	storedIdOf(self, data, action);
	assertTenant(self.context.name, tenantOfCall(self), data);
	// A soft delete writes what the row already holds.
	if (action === "update") assertWellFormed(self.context.name, data);
	if (self.context.sequences !== undefined) await assertNumbers(self, data);
	await referencesExist(self, data);
	const written = await write(self, data);
	if (written.version !== undefined && isEntity(entity)) {
		storeEntityVersion(entity, written.version as number);
	}
}

const update = writeAction(async (self, entity: unknown) => {
	await writeEntity(self, entity);
	return entity;
});

function isPlainObject(
	value: unknown,
): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `increment` reads of the schema of a number. */
interface NumberSchema {
	readonly type: "number" | "integer";
	readonly multipleOf?: number;
}

/** The schema of `field` when it is a property holding a number. */
function numberSchemaOf(
	field: BlueprintField | undefined,
): NumberSchema | undefined {
	if (field === undefined) return undefined;
	const property = fieldOf(field);
	if (!isProperty(property)) return undefined;
	const schema = rawTypeOf(property.type.schema) as { type?: unknown };
	return schema.type === "number" || schema.type === "integer"
		? (schema as NumberSchema)
		: undefined;
}

/** The schema of `key` of `entity` when `increment` takes it: a number in its `change` list. */
export function incrementSchemaOf(
	entity: AnyRepositoryEntity,
	key: string,
): NumberSchema | undefined {
	const { change } = entity.options as { readonly change: readonly string[] };
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	return change.includes(key) && !isEncryptedKey(entity, key)
		? numberSchemaOf(properties[key])
		: undefined;
}

/** How `incrementMany` checks what it adds to `key`, a key `increment` takes, or why it cannot take it. */
export function manySumOf(
	entity: AnyRepositoryEntity,
	key: string,
): SumRule | string {
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField>
	>;
	return sumRuleOf(
		fieldOf(properties[key] as BlueprintField) as AnyPropertyConstructor,
	);
}

/**
 * Why `delta` cannot be added to a key of `schema`, if it cannot: the sum
 * would be a value the entity refuses, in a row no read could give back. A
 * minimum or a maximum depends on what is stored, which is not known here. A
 * fractional `multipleOf` is not checked: the difference of two decimals the
 * key holds, as 1.01 - 1, is rarely an exact multiple.
 */
export function deltaIssueOf(
	{ type, multipleOf }: NumberSchema,
	delta: number,
): string | undefined {
	if (type === "integer" && !Number.isInteger(delta)) {
		return "Expected an integer.";
	}
	return Number.isInteger(multipleOf) && delta % (multipleOf as number) !== 0
		? `Expected a multiple of ${multipleOf}.`
		: undefined;
}

/**
 * `deltas`, checked: each key is a number in the `change` list of the
 * entity, each value a finite number that the key can hold a sum of. Throws `InvalidRepositoryIncrement`
 * with an issue for each that is not.
 */
function deltasOf(
	context: RepositoryContext,
	deltas: unknown,
): Readonly<Record<string, number>> {
	const { name: source } = context;
	const fail = (reason: string, issues: readonly Issue[]): never => {
		throw new InvalidRepositoryIncrement({
			source,
			details: { reason, issues },
		});
	};
	if (!isPlainObject(deltas) || Object.keys(deltas).length === 0) {
		const message = "Expected an object of the numbers to add, by key.";
		fail(message, [{ code: "invalid_type", path: [], message, source }]);
	}
	const issues: Issue[] = [];
	for (const [key, value] of Object.entries(deltas as object)) {
		const schema = incrementSchemaOf(context.entity, key);
		if (key === context.scope?.key) {
			issues.push({
				code: "undeclared_key",
				path: [key],
				message: `"${key}" holds the tenant of ${recordNameOf(context.entity)} and never changes.`,
				source,
			});
		} else if (isEncryptedKey(context.entity, key)) {
			issues.push({
				code: "undeclared_key",
				path: [key],
				message: `"${key}" is encrypted and cannot be incremented.`,
				source,
			});
		} else if (schema === undefined) {
			issues.push({
				code: "undeclared_key",
				path: [key],
				message: `"${key}" is not a number in the change list of ${recordNameOf(context.entity)}.`,
				source,
			});
		} else if (typeof value !== "number" || !Number.isFinite(value)) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: "Expected a finite number.",
				source,
			});
		} else {
			const message = deltaIssueOf(schema, value);
			if (message !== undefined) {
				issues.push({ code: "invalid_value", path: [key], message, source });
			}
		}
	}
	if (issues.length > 0) {
		fail(
			`"${source}" cannot increment ${issues.map((issue) => `"${issue.path[0]}"`).join(", ")}.`,
			issues,
		);
	}
	return deltas as Readonly<Record<string, number>>;
}

/**
 * The entity `increment` creates for `id` when it holds none: `input`
 * without identity keys, with each delta added to its value (0 when left
 * out), built and validated by the entity, with its `onCreate` events.
 */
function createdOf(
	context: RepositoryContext,
	id: IdValue,
	input: unknown,
	deltas: Readonly<Record<string, number>>,
): object {
	const identity = identityKeysOf(context.entity);
	const value: Record<string, unknown> = isPlainObject(input)
		? Object.fromEntries(
				Object.entries(input).filter(([key]) => !identity.includes(key)),
			)
		: {};
	for (const [key, delta] of Object.entries(deltas)) {
		const base = value[key];
		value[key] = (typeof base === "number" ? base : 0) + delta;
	}
	const Entity = context.entity as unknown as new (value: unknown) => object;
	const entity = new Entity({ ...value, id });
	enqueueLifecycle(entity, "onCreate");
	return entity;
}

/** The key `field` was stored under before (`renamedFrom`), if any. */
export function renamedFromOf(
	field: BlueprintField | undefined,
): string | undefined {
	if (field === undefined) return undefined;
	const property = fieldOf(field);
	if (!isProperty(property)) return undefined;
	const { renamedFrom } = property.type as { readonly renamedFrom?: unknown };
	return typeof renamedFrom === "string" ? renamedFrom : undefined;
}

/**
 * Before the provider writes `keys` of the row `id`: when one of them was
 * renamed (`renamedFrom`) and the stored row still holds the old key,
 * writes the row brought up first, so a delta adds to the value it had,
 * not to 0, and a condition reads it (the provider uses the stored keys, and
 * the read that follows would leave the old one out). A row written in between (a
 * versioned conflict) is already in the current shape.
 */
async function bringUpRenamed(
	self: Internal,
	id: IdValue,
	keys: readonly string[],
): Promise<void> {
	const { context } = self;
	const properties = context.entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const renamed: [string, string][] = [];
	for (const key of keys) {
		const from = renamedFromOf(properties[key]);
		if (from !== undefined) renamed.push([key, from]);
	}
	if (renamed.length === 0) return;
	const stored = await self.provider.findOne(context, {
		where: ownWhere(self, { id }),
		withDeleted: true,
		...(context.expiry === undefined ? {} : { withExpired: true }),
	});
	if (
		stored === undefined ||
		!renamed.some(
			([key, from]) => stored[key] === undefined && Object.hasOwn(stored, from),
		)
	) {
		return;
	}
	const data = withSchemaVersion(
		context.entity,
		upcast(context.name, fullUpcastPlanOf(context.entity), stored, false),
	);
	const expected = stored.version;
	try {
		await self.provider.update(
			context,
			data,
			isVersionedEntityClass(context.entity) && typeof expected === "number"
				? { expectedVersion: expected }
				: undefined,
		);
	} catch (error) {
		if (
			!(error instanceof Exception) ||
			!error.is(RepositoryConcurrencyConflict)
		) {
			throw error;
		}
	}
}

/** Throws `InvalidRepositoryQuery` for a text of `data` that is not well formed. */
function assertWellFormed(source: string, data: RepositoryData): void {
	const key = Object.keys(data).find((key) => holdsHalfPair(data[key]));
	if (key === undefined) return;
	throw new InvalidRepositoryQuery({
		source,
		details: {
			reason: `"${key}" takes a text without half a surrogate pair.`,
			// With issues, so that an output answers it as invalid input.
			issues: [
				{
					code: "invalid_value",
					path: [key],
					message: "Expected a text without half a surrogate pair.",
					source,
				},
			],
		},
	});
}

/** `assertWellFormed` for an id given by itself, before the provider gets it. */
function assertWellFormedId(source: string, id: IdValue): void {
	assertWellFormed(source, { id });
}

/** `dataOf` of `entity`; throws `TenantMismatch` when it is of another tenant than the call. */
function ownDataOf(self: Internal, entity: unknown): RepositoryData {
	const data = self.dataOf(entity);
	assertTenant(self.context.name, tenantOfCall(self), data);
	return data;
}

const increment = writeAction(
	async (self, target: unknown, deltas: unknown, options: unknown) => {
		const { context } = self;
		const id = isIdValue(target)
			? target
			: storedIdOf(self, ownDataOf(self, target), "increment");
		assertWellFormedId(context.name, id);
		const checked = deltasOf(context, deltas);
		if (options !== undefined && !isPlainObject(options)) {
			invalid(context.name, "Expected the options of increment as an object.");
		}
		const versioned = isVersionedEntityClass(context.entity);
		if (versioned) assertVersioning(self);
		const { create } = (options ?? {}) as { readonly create?: unknown };
		// The row it would create holds the id given, which the database must assign.
		if (create !== undefined && assignsIdsOnInsert(context.entity)) {
			rejectGivenId(self, id);
		}
		if (create !== undefined && context.sequences !== undefined) {
			unsupportedSequence(
				context.name,
				context.entity,
				`${recordNameOf(context.entity)} has a sequence, whose numbers only create assigns: increment cannot create one.`,
			);
		}
		const created =
			create === undefined
				? undefined
				: createdOf(context, id, withTenant(self, create), checked);
		if (created !== undefined)
			await referencesExist(self, ownDataOf(self, created));
		await bringUpRenamed(self, id, Object.keys(checked));
		const row = created === undefined ? undefined : self.dataOf(created);
		const malformed = Object.keys(row ?? {}).filter((key) =>
			holdsHalfPair(row?.[key]),
		);
		if (malformed.length > 0) {
			throw new InvalidRepositoryIncrement({
				source: context.name,
				details: {
					reason: `"${context.name}" cannot create a text with half a surrogate pair.`,
					issues: malformed.map((key) => ({
						code: "invalid_value",
						path: [key],
						message: "Expected a text without half a surrogate pair.",
						source: context.name,
					})),
				},
			});
		}
		const stored = await (
			self.provider.increment as NonNullable<IRepositoryProvider["increment"]>
		)(context, id, versioned ? { ...checked, version: 1 } : checked, {
			set: { updatedAt: nowOf(context) },
			...(row === undefined ? {} : { create: row }),
			// An expired record counts as absent: created again, or not found.
			...(context.expiry === undefined
				? {}
				: { now: expiryOf(self, false).now }),
		});
		// An increment always sets `updatedAt`: a row without it is the one created.
		if (created !== undefined && stored.updatedAt === undefined) return created;
		const entity = await self.hydrate(stored);
		enqueueLifecycle(entity, "onUpdate");
		return entity;
	},
);

/** Throws `InvalidRepositoryDeclaration` when the provider has no atomic `patch`, which may only be known once an application starts. */
function assertPatching(name: string, provider: IRepositoryProvider): void {
	if (
		provider.capabilities?.patch === true &&
		typeof provider.patch === "function"
	) {
		return;
	}
	invalid(
		name,
		'"patch" needs a provider with an atomic patch (capabilities.patch).',
	);
}

const patch = writeAction(
	async (self, target: unknown, given: unknown, options: unknown) => {
		const { context } = self;
		const id = isIdValue(target)
			? target
			: storedIdOf(self, ownDataOf(self, target), "patch");
		assertWellFormedId(context.name, id);
		const { set, clear } = patchSetOf(context, given, options);
		const { where, absent } = patchConditionOf(context, options);
		assertPatching(context.name, self.provider);
		const versioned = isVersionedEntityClass(context.entity);
		if (versioned) assertVersioning(self);
		await referencesExist(self, set);
		await bringUpRenamed(self, id, [
			...Object.keys(set),
			...clear,
			...Object.keys(where ?? {}),
			...absent,
		]);
		const stored = await (
			self.provider.patch as NonNullable<IRepositoryProvider["patch"]>
		)(
			context,
			id,
			{ ...set, updatedAt: nowOf(context) },
			{
				...(where === undefined ? {} : { where }),
				...(absent.length === 0 ? {} : { absent }),
				...(clear.length === 0 ? {} : { clear }),
				...(versioned ? { versioned } : {}),
				...(context.expiry === undefined
					? {}
					: { now: expiryOf(self, false).now }),
			},
		);
		if (stored === undefined) return undefined;
		const entity = await self.hydrate(stored);
		enqueueLifecycle(entity, "onUpdate");
		return entity;
	},
);

/**
 * What a write over many rows does to each, from the `set` or the `by` it is
 * given: the keys that must differ from row to row, or that hold the value of
 * a key that was renamed, are written one by one.
 */
function manyChangeOf(
	self: Internal,
	action: ManyAction,
	change: unknown,
): Omit<ProviderManyWrite, "limit"> {
	const { context } = self;
	const versioned = isVersionedEntityClass(context.entity);
	if (versioned) assertVersioning(self);
	const now = nowOf(context);
	if (action === "deleteMany") {
		return stateOf(self).deletion === "hard"
			? { remove: true }
			: { set: { deletedAt: now, updatedAt: now }, versioned };
	}
	const { set, clear } =
		action === "patchMany"
			? patchSetOf(context, change)
			: { set: {}, clear: [] };
	const deltas = action === "patchMany" ? {} : deltasOf(context, change);
	const properties = context.entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const refuse = (key: string, why: string): never => {
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: {
				reason: `"${action}" cannot write "${key}", which ${why}: write each entity.`,
			},
		});
	};
	for (const key of [...Object.keys(set), ...clear, ...Object.keys(deltas)]) {
		const why = context.unique.includes(key)
			? "is unique, so no two rows hold the same"
			: renamedFromOf(properties[key]) !== undefined
				? "was renamed, and a row may still hold its old key"
				: undefined;
		if (why !== undefined) refuse(key, why);
	}
	const bounds: Record<string, ProviderNumberBounds> = {};
	for (const [key, delta] of Object.entries(deltas)) {
		const rule = manySumOf(context.entity, key);
		if (typeof rule === "string") refuse(key, rule);
		const message = missedMultipleOf(rule as SumRule, delta);
		if (message !== undefined) {
			throw new InvalidRepositoryIncrement({
				source: context.name,
				details: {
					reason: `"${context.name}" cannot increment "${key}".`,
					issues: [
						{
							code: "invalid_value",
							path: [key],
							message,
							source: context.name,
						},
					],
				},
			});
		}
		bounds[key] = (rule as SumRule).bounds;
	}
	return { set: { ...set, updatedAt: now }, clear, deltas, bounds, versioned };
}

const MANY = Object.keys(MANY_ACTIONS) as ManyAction[];
/** An action that writes many rows. */
const writingMany = (action: ManyAction): Method =>
	writeAction(async (self, options: unknown) => {
		const { context, provider } = self;
		const { where, limit, change } = readMany(context.name, action, options);
		const write = manyChangeOf(self, action, change);
		assertWritesMany(context.name, action, provider);
		if (write.set !== undefined) await referencesExist(self, write.set);
		const query = planned(self, action, queryOf(self, { where }), []);
		const written = await provider.writeMany(context, query, {
			...write,
			limit,
		});
		if (written === undefined) {
			throw new RepositoryLimitExceeded({
				source: context.name,
				details: { action, limit },
			});
		}
		if (written.outside !== undefined) {
			const keys = written.outside.map((key) => `"${key}"`).join(" or ");
			throw new InvalidRepositoryIncrement({
				source: context.name,
				details: {
					reason: `"${action}" would take ${keys} of an entity out of what it may hold, so it wrote none.`,
					issues: written.outside.map((key) => ({
						code: "invalid_value",
						path: [key],
						message: "The sum is out of the bounds of the key.",
						source: context.name,
					})),
				},
			});
		}
		return { count: written.count };
	});

/**
 * A view of `repository` that reads and writes through the providers of
 * `scope` (a transaction), as the repositories of a use case do.
 */
function viewOf(
	repository: object,
	scope: ExecutionScope | undefined,
): Internal {
	const view = Object.create(repository) as Internal;
	if (scope !== undefined) {
		Object.defineProperty(view, ScopeKey, { value: scope });
		const state = stateOf(repository);
		// That of a scoped repository comes from the scope, with its tenant.
		if (state.scope === undefined) {
			Object.defineProperty(view, "provider", {
				value: callProviderOf(state, scope),
			});
		}
	}
	return view;
}

/** The entities of a child repository a delete cascades to, with the view that deletes them. */
interface Cascade {
	readonly view: Internal;
	readonly entities: readonly object[];
}

/**
 * The entities the delete of the entities of `ids` (of `state`) cascades to,
 * at any depth, parents before their children, read before anything is
 * written. Throws `RepositoryDeleteRestricted` when a child that restricts
 * the delete holds one of them. An entity reached twice is deleted once.
 *
 * The children of a parent scoped by the same context key are those of its
 * tenant. A parent every tenant shares may have children of another one,
 * which are neither deleted nor left behind: the delete throws
 * `TenantMismatch`, or is restricted. `first` is the level of the entity
 * deleted: when it is the tenant itself (the key of the scope holds its id),
 * its id scopes the children if the call has no tenant.
 */
async function cascadeOf(
	source: string,
	state: RepositoryState,
	ids: readonly IdValue[],
	scope: ExecutionScope | undefined,
	plan: Cascade[],
	seen: Map<RepositoryState, Set<unknown>>,
	first = true,
): Promise<void> {
	for (const child of state.children ?? []) {
		const childState = stateOf(child.repository);
		const childScope =
			first &&
			childState.scope?.key === child.key &&
			!hasTenant(childState, scope)
				? {
						...scope,
						providers: scope?.providers ?? new Map(),
						context: {
							...(scope?.context as object | undefined),
							[childState.scope.context]: ids[0],
						},
					}
				: scope;
		const view = viewOf(child.repository, childScope);
		const shared =
			childState.scope !== undefined &&
			childState.scope.context !== state.scope?.context;
		const provider = shared
			? unfilteredProviderOf(childState, childScope)
			: view.provider;
		const query = {
			where: { [child.key]: { in: ids } },
			withDeleted: childState.deletion === "hard",
		};
		if (child.onDelete === "restrict") {
			const held = await provider.findOne(view.context, {
				...query,
				...expiryOf(view, false),
			});
			if (held !== undefined) {
				throw new RepositoryDeleteRestricted({
					source,
					details: {
						id: held[child.key] as IdValue,
						child: childState.name,
						key: child.key,
					},
				});
			}
			continue;
		}
		const rows = await provider.findMany(view.context, {
			...query,
			...expiryOf(view, true),
		});
		if (shared) {
			const tenant = tenantOfCall(view);
			for (const row of rows) assertTenant(childState.name, tenant, row);
		}
		const done = seen.get(childState) ?? new Set<unknown>();
		seen.set(childState, done);
		const fresh = rows.filter((row) => !done.has(row.id));
		if (fresh.length === 0) continue;
		for (const row of fresh) done.add(row.id);
		const entities = await view.hydrateMany(fresh);
		plan.push({ view, entities });
		await cascadeOf(
			source,
			childState,
			fresh.map((row) => row.id as IdValue),
			childScope,
			plan,
			seen,
			false,
		);
	}
}

/**
 * Destroys `entity` and stores it so: hard or soft as the repository deletes.
 * A hard delete with `expected` removes only the row stored at that version,
 * on a provider that checks versions.
 */
async function deleteStored(
	self: Internal,
	entity: unknown,
	expected?: number,
): Promise<void> {
	const destroyable = entity as {
		readonly isDeleted: boolean;
		destroy(): void;
	};
	if (!destroyable.isDeleted) destroyable.destroy();
	if (stateOf(self).deletion === "soft") {
		await writeEntity(self, entity, "delete");
	} else {
		const id = self.dataOf(entity).id as IdValue;
		if (
			expected !== undefined &&
			self.provider.capabilities?.versioning === true
		) {
			await self.provider.remove(self.context, id, {
				expectedVersion: expected,
			});
		} else await self.provider.remove(self.context, id);
	}
}

const remove = writeAction(async (self, target: unknown, options: unknown) => {
	const { context } = self;
	const { version } = (options ?? {}) as { readonly version?: number };
	let entity = target;
	if (isIdValue(target)) {
		assertWellFormedId(context.name, target);
		const data = await rowToWrite(self, target);
		if (data === undefined) {
			throw new RepositoryEntityNotFound({
				source: context.name,
				details: { id: target },
			});
		}
		entity = await self.hydrate(data);
	}
	if (version !== undefined) {
		assertVersion(context.name, entity as object, version);
	}
	const data = ownDataOf(self, entity);
	// Checked before `destroy`, which would change the entity for nothing.
	const id = storedIdOf(self, data, "delete");
	if (entity === target) await assertStoredTenant(self, id);
	// The children an application gave it: all read, and every restriction
	// checked, before anything is written; then deleted, the deepest first.
	const state = stateOf(self);
	const plan: Cascade[] = [];
	if (state.children !== undefined && state.children.length > 0) {
		// The version of the row as stored, compared before any child is
		// deleted: the entity given may be older than it.
		if (version !== undefined && entity === target) {
			const stored = await rowToWrite(self, id);
			if (stored === undefined) {
				throw new RepositoryEntityNotFound({
					source: context.name,
					details: { id },
				});
			}
			assertVersion(
				context.name,
				(await self.hydrate(stored)) as object,
				version,
			);
		}
		await cascadeOf(
			context.name,
			state,
			[id],
			executionScopeOf(self),
			plan,
			new Map(),
		);
		for (const { view, entities } of [...plan].reverse()) {
			for (const child of entities) await deleteStored(view, child);
		}
	}
	await deleteStored(self, entity, version);
	// Their events go up with the entity deleted, after its own.
	for (const { entities } of plan) {
		for (const child of entities) moveEntityEvents(child, entity as object);
	}
	return entity;
});

const restore = writeAction(async (self, target: unknown, options: unknown) => {
	const { context } = self;
	const { version } = (options ?? {}) as { readonly version?: number };
	const id = isIdValue(target)
		? target
		: storedIdOf(self, self.dataOf(target), "restore");
	assertWellFormedId(context.name, id);
	const data = await rowToWrite(self, id, { withDeleted: true });
	if (data === undefined) {
		throw new RepositoryEntityNotFound({
			source: context.name,
			details: { id },
		});
	}
	if (version !== undefined) {
		assertVersion(
			context.name,
			(await self.hydrate(data)) as object,
			version,
			(options as { readonly [ShowsCurrent]?: unknown })[ShowsCurrent] === true,
		);
	}
	if (data.deletedAt === undefined) return self.hydrate(data);
	// Written back in the current shape, as any write is.
	const [current] = upcastRows(stateOf(self), [data]) as [RepositoryData];
	const { deletedAt: _deletedAt, ...alive } = current;
	const restored = withSchemaVersion(context.entity, {
		...alive,
		updatedAt: nowOf(context),
	});
	// Accepted before it is written: a row the entity rejects, or one that
	// misses a relation, stays deleted.
	const entity = await self.hydrate(restored);
	const written = await write(self, restored);
	if (written.version !== undefined) {
		storeEntityVersion(entity, written.version as number);
	}
	// After the write: a row refused or in conflict raises nothing.
	enqueueLifecycle(entity, "onRestore");
	return entity;
});

const count = action(async (self, query: unknown) => {
	// The order does not change a count, so it does not keep an index out.
	const prepared = planned(self, "count", queryOf(self, query), []);
	if (isImpossible(self, prepared.where)) return 0;
	return self.provider.count(self.context, prepared);
});

/** Throws `InvalidRepositoryDeclaration` when the provider has no `aggregate`, which may only be known once an application starts. */
function assertAggregating(name: string, provider: IRepositoryProvider): void {
	if (
		provider.capabilities?.aggregates === true &&
		typeof provider.aggregate === "function"
	)
		return;
	invalid(
		name,
		'"aggregate" needs a provider that adds up its rows (capabilities.aggregates). Without one, keep the number in an entity of its own, by "increment".',
	);
}

const aggregate = action(async (self, options: unknown) => {
	const { query, asked, rowsOf } = readAggregate(self.context, options);
	const { provider, context } = self;
	assertAggregating(context.name, provider);
	const prepared = planned(self, "aggregate", queryOf(self, query), []);
	if (isImpossible(self, prepared.where)) return rowsOf([]);
	return rowsOf(
		await (
			provider.aggregate as NonNullable<IRepositoryProvider["aggregate"]>
		).call(provider, context, prepared, asked),
	);
});

/** Throws `InvalidRepositoryDeclaration` when the provider does not search words, which may only be known once an application starts. */
function assertSearching(name: string, provider: IRepositoryProvider): void {
	if (provider.capabilities?.search === true) return;
	invalid(
		name,
		'An index with "search" needs a provider that searches words (capabilities.search): Postgres, SQLite and the memory have it, and DynamoDB does not.',
	);
}

/** The options of the query of `search`. */
const SEARCH_OPTIONS = [
	"where",
	"limit",
	"offset",
	"withDeleted",
	"withExpired",
];

const search = action(async (self, text: unknown, given: unknown = {}) => {
	const { provider, context } = self;
	const { name } = context;
	assertSearching(name, provider);
	const words = askedWordsOf(name, text);
	const { excerpts = false, ...query } = (
		isPlainObject(given) ? given : { excerpts: given }
	) as { readonly excerpts?: unknown };
	if (typeof excerpts !== "boolean") {
		throw new InvalidRepositoryQuery({
			source: name,
			details: {
				reason: isPlainObject(given)
					? "Expected excerpts to be boolean."
					: "Expected a query object.",
			},
		});
	}
	// Its order is its own: `queryOf` takes the options `findPage` does.
	const other = Object.keys(query).find((key) => !SEARCH_OPTIONS.includes(key));
	if (other !== undefined) {
		throw new InvalidRepositoryQuery({
			source: name,
			details: { reason: `Unknown query option "${other}" of a search.` },
		});
	}
	const { limit = 20, offset = 0, ...prepared } = queryOf(self, query);
	const where = parseWhere(context.entity, prepared.where);
	assertOperators(name, provider, where);
	assertSearchable(name, stateOf(self).text, where);
	if (words.length === 0 || matchesNothing(where)) {
		return { items: [], total: 0, limit, offset, excerpts: [] };
	}
	const { index, ...searched } = searchIndexOf(context.indexes) as NonNullable<
		ReturnType<typeof searchIndexOf>
	>;
	const asked = { ...prepared, index, search: { ...searched, words } };
	const [rows, total] = await Promise.all([
		provider.findMany(context, { ...asked, limit, offset }),
		provider.count(context, asked),
	]);
	const items = await self.hydrateMany(rows);
	return {
		items,
		total,
		limit,
		offset,
		excerpts: excerpts ? excerptsOf(items, asked.search) : [],
	};
});

/** The provider methods each action calls. */
const NEEDS: Readonly<Record<string, readonly (keyof IRepositoryProvider)[]>> =
	{
		findBy: ["findOne"],
		findManyBy: ["findMany"],
		create: ["insert"],
		update: ["update"],
		delete: ["findOne", "remove"],
		restore: ["findOne", "update"],
		count: ["count"],
		aggregate: ["aggregate"],
		search: ["findMany", "count"],
		findMany: ["findMany"],
		exists: ["findOne"],
		findPage: ["findMany", "count"],
		findCursor: ["findMany"],
		explain: [],
		increment: ["increment"],
		patch: ["patch"],
		patchMany: ["writeMany"],
		incrementMany: ["writeMany"],
		deleteMany: ["writeMany"],
		forEachPage: ["findMany"],
	};

function capitalize(key: string): string {
	return `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/** Why `action` is not one of `methods`, pointing to the find of the other kind. */
function unknownAction(
	entity: string,
	action: string,
	methods: ReadonlyMap<string, unknown>,
): string {
	const many = /^findManyBy(.+)$/.exec(action)?.[1];
	const one = many === undefined ? /^findBy(.+)$/.exec(action)?.[1] : undefined;
	const suffix = many ?? one;
	const key =
		suffix === undefined
			? undefined
			: `${suffix.charAt(0).toLowerCase()}${suffix.slice(1)}`;
	if (one !== undefined && methods.has(`findManyBy${one}`)) {
		return `"${action}" requires "${key}" to be a unique key of ${entity}.`;
	}
	if (many !== undefined && methods.has(`findBy${many}`)) {
		return `"${action}" is not available for the unique key "${key}" of ${entity}; use "findBy${many}".`;
	}
	return `"${action}" is not an action of ${entity}.`;
}

function invalid(source: string, reason: string): never {
	throw new InvalidRepositoryDeclaration({ source, details: { reason } });
}

/**
 * Throws `InvalidEntitySchemaVersion` when a previous name of `entity` is its
 * own record name: `entityOf` only knows the `name` option, and an entity
 * without one is named by its class, known here. Moving its rows from that
 * name to itself would remove them (`app.migrate({ destructive: true })`).
 */
function assertPreviousNames(entity: object): void {
	const own = recordNameOf(entity);
	const previous =
		(entity as { readonly [EntitySettings]?: EntityStorageSettings })[
			EntitySettings
		]?.previousNames ?? [];
	if (!previous.includes(own)) return;
	throw new InvalidEntitySchemaVersion({
		source: own,
		details: {
			reason: `"${own}" cannot be a previous name: expected an identifier other than the name of the entity.`,
		},
	});
}

const INDEX_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The indexes of `settings.indexes`, checked against `entity` and frozen:
 * each holds known, distinct `where` keys, at least one unless it has an
 * `orderBy` or a `startsWith`, one of these two at most, and an optional
 * scalar `orderBy` that is not sensitive (a sensitive key may be looked up by
 * equality, never ordered, as with a cursor); two indexes on the same keys and order throw.
 */
function indexesOf(
	name: string,
	entity: AnyRepositoryEntity,
	declared: unknown,
): Readonly<Record<string, RepositoryIndex>> {
	if (declared === undefined) return Object.freeze({});
	if (
		typeof declared !== "object" ||
		declared === null ||
		Array.isArray(declared)
	) {
		invalid(name, "Expected indexes to be an object of indexes by name.");
	}
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const sensitive = entity.options.sensitive as readonly string[];
	const keyOf = (index: string, key: unknown, ordering = false): string => {
		if (
			typeof key !== "string" ||
			(!Object.hasOwn(properties, key) &&
				localizedPathOf(entity, key) === undefined)
		) {
			const refusal =
				typeof key === "string" ? languageRefusal(entity, key) : undefined;
			invalid(
				name,
				`The index "${index}" names "${String(key)}", ${refusal === undefined ? `which is not a key of ${recordNameOf(entity)}.` : `and ${refusal}`}`,
			);
		}
		if (ordering && sensitive.includes(baseKeyOf(entity, key))) {
			invalid(
				name,
				`The index "${index}" orders by "${key}", which is sensitive and cannot be ordered.`,
			);
		}
		return key;
	};
	const seen = new Map<string, string>();
	const indexes: Record<string, RepositoryIndex> = {};
	for (const [index, value] of Object.entries(declared)) {
		if (!INDEX_NAME.test(index) || index === "__proto__") {
			invalid(
				name,
				`Expected the index "${index}" to be named by an identifier.`,
			);
		}
		if (
			typeof value !== "object" ||
			value === null ||
			Array.isArray(value) ||
			Object.keys(value).some(
				(key) =>
					!["where", "orderBy", "startsWith", "search", "language"].includes(
						key,
					),
			) ||
			!Array.isArray(value.where) ||
			(value.where.length === 0 &&
				value.orderBy === undefined &&
				value.startsWith === undefined &&
				value.search === undefined) ||
			(value.language !== undefined && value.search === undefined) ||
			(value.orderBy !== undefined && value.startsWith !== undefined)
		) {
			invalid(
				name,
				`Expected the index "${index}" to be { where: [keys], orderBy?: key } or { where: [keys], startsWith: key }, or { where: [], search: [keys], language? }.`,
			);
		}
		const searched =
			value.search === undefined
				? undefined
				: checkSearchIndex(entity, value, (reason) =>
						invalid(name, `The index "${index}" ${reason}.`),
					);
		if (searched !== undefined) {
			const other = searchIndexOf(indexes)?.index;
			if (other !== undefined) {
				invalid(
					name,
					`The indexes "${other}" and "${index}" both have search, and a repository has one at most: put their keys in one.`,
				);
			}
			indexes[index] = Object.freeze({ where: Object.freeze([]), ...searched });
			continue;
		}
		const where = (value.where as unknown[]).map((key) => keyOf(index, key));
		if (new Set(where).size !== where.length) {
			invalid(name, `The index "${index}" names a key twice in where.`);
		}
		const orderBy =
			value.orderBy === undefined
				? undefined
				: keyOf(index, value.orderBy, true);
		if (orderBy !== undefined) {
			const field = fieldAt(entity, orderBy);
			if (
				isBlueprint(field) ||
				isBlueprintList(field) ||
				isBlueprintVariant(field) ||
				recordFieldOf(field)
			) {
				invalid(
					name,
					`The index "${index}" orders by "${orderBy}", which is not scalar.`,
				);
			}
		}
		const startsWith =
			value.startsWith === undefined
				? undefined
				: keyOf(index, value.startsWith);
		const signature = JSON.stringify([
			[...where].sort(),
			orderBy ?? null,
			startsWith ?? null,
		]);
		const other = seen.get(signature);
		if (other !== undefined) {
			invalid(name, `The indexes "${other}" and "${index}" are the same.`);
		}
		seen.set(signature, index);
		indexes[index] = Object.freeze({
			where: Object.freeze(where),
			...(orderBy === undefined ? {} : { orderBy }),
			...(startsWith === undefined ? {} : { startsWith }),
		});
	}
	return Object.freeze(indexes);
}

/**
 * The keys of `settings.text`, checked against `entity` and frozen: distinct
 * keys that hold a text, none of them sensitive, since what is kept to search
 * a value tells the value.
 */
function textOf(
	name: string,
	entity: AnyRepositoryEntity,
	declared: unknown,
): readonly string[] {
	if (declared === undefined) return Object.freeze([]);
	if (!Array.isArray(declared)) {
		invalid(name, 'Expected text to be a list of keys, e.g. ["name"].');
	}
	const { properties } = entity.blueprint;
	const seen = new Set<string>();
	for (const key of declared as unknown[]) {
		if (typeof key !== "string" || !Object.hasOwn(properties, key)) {
			invalid(
				name,
				`text names "${String(key)}", which is not a key of ${recordNameOf(entity)}.`,
			);
		}
		if (seen.has(key)) invalid(name, `text names "${key}" twice.`);
		if ((entity.options.sensitive as readonly string[]).includes(key)) {
			invalid(
				name,
				`text names "${key}", which is sensitive and cannot be searched.`,
			);
		}
		if (orderKindOf(entity, key) !== "text") {
			invalid(name, `text names "${key}", which does not hold a text.`);
		}
		seen.add(key);
	}
	return Object.freeze([...seen]);
}

/**
 * The parents of a repository of `entity` named `name`, validated: each by a
 * key of its entity holding a single value (the id of the parent, not an
 * entity, a record or a list), with a repository made by `repositoryOf` and
 * `onDelete`. A parent that is, or has above it, a repository of `entity`
 * makes a cycle, which a delete could not walk.
 */
function parentsOf(
	name: string,
	entity: AnyRepositoryEntity,
	parents: unknown,
): Readonly<Record<string, RepositoryParentState>> {
	if (parents === undefined) return Object.freeze({});
	if (
		typeof parents !== "object" ||
		parents === null ||
		Array.isArray(parents)
	) {
		invalid(
			name,
			'Expected parents to be an object of { repository, onDelete } by the key holding the id of the parent, e.g. { moduleId: { repository: Modules, onDelete: "cascade" } }.',
		);
	}
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const identity = new Set<string>(assignedKeysOf(entity));
	const found: Record<string, RepositoryParentState> = {};
	for (const [key, parent] of Object.entries(parents)) {
		const field = Object.hasOwn(properties, key) ? properties[key] : undefined;
		if (field === undefined) {
			invalid(
				name,
				`The parent "${key}" is not a key of ${recordNameOf(entity)}.`,
			);
		}
		if (identity.has(key)) {
			invalid(
				name,
				`The parent "${key}" is an identity key; a parent is held by a key of its own.`,
			);
		}
		if (
			isBlueprintList(field) ||
			isBlueprint(field) ||
			isBlueprintVariant(field) ||
			recordFieldOf(field) !== undefined
		) {
			invalid(
				name,
				`The parent "${key}" must hold the id of the parent, a single value, not an entity, a record or a list.`,
			);
		}
		if (typeof parent !== "object" || parent === null) {
			invalid(name, `Expected parents.${key} to be { repository, onDelete }.`);
		}
		const extra = Object.keys(parent).filter(
			(option) => option !== "repository" && option !== "onDelete",
		);
		if (extra.length > 0) {
			invalid(
				name,
				`parents.${key} takes repository and onDelete, not ${extra.join(", ")}.`,
			);
		}
		const { repository, onDelete } = parent as {
			readonly repository?: unknown;
			readonly onDelete?: unknown;
		};
		const state = findState(repository);
		if (state === undefined) {
			invalid(
				name,
				`Expected parents.${key}.repository to be a repository made by repositoryOf.`,
			);
		}
		if (onDelete !== "cascade" && onDelete !== "restrict") {
			invalid(
				name,
				`Expected parents.${key}.onDelete to be "cascade" or "restrict".`,
			);
		}
		const origin = declarationOf(state);
		const above = [origin];
		for (let index = 0; index < above.length; index++) {
			const current = above[index] as RepositoryState;
			if (current.entity === entity) {
				invalid(
					name,
					`The parent "${key}" makes a cycle: ${current.name} holds ${recordNameOf(entity)}, the entity of this repository. A delete walks parents to children, so they cannot loop.`,
				);
			}
			for (const next of Object.values(current.parents)) {
				if (!above.includes(next.state)) above.push(next.state);
			}
		}
		found[key] = Object.freeze({ state: origin, onDelete });
	}
	return Object.freeze(found);
}

/**
 * The `scope` of a repository of `entity` named `name`, validated: a
 * required key of the entity holding a text or a number, and the name of a
 * context key.
 */
function scopeOf(
	name: string,
	entity: AnyRepositoryEntity,
	declared: unknown,
): RepositoryScope | undefined {
	if (declared === undefined) return undefined;
	const { key, context, ...extra } = (
		isPlainObject(declared) ? declared : {}
	) as { readonly key?: unknown; readonly context?: unknown };
	if (
		typeof key !== "string" ||
		typeof context !== "string" ||
		!INDEX_NAME.test(context) ||
		context === "__proto__" ||
		Object.keys(extra).length > 0
	) {
		invalid(
			name,
			'Expected scope to be { key, context }, the key of the entity holding the tenant and the context key giving it, e.g. { key: "projectId", context: "projectId" }.',
		);
	}
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const declaredField = Object.hasOwn(properties, key)
		? properties[key]
		: undefined;
	if (declaredField === undefined) {
		invalid(
			name,
			`The scope key "${key}" is not a key of ${recordNameOf(entity)}.`,
		);
	}
	if (assignedKeysOf(entity).includes(key)) {
		invalid(
			name,
			`The scope key "${key}" is an identity key; a tenant is held by a key of its own.`,
		);
	}
	if (derivedSourcesOf(entity).has(key)) {
		invalid(
			name,
			`The scope key "${key}" is derived from the other keys of ${recordNameOf(entity)}; a tenant is the one of the context of the call.`,
		);
	}
	const property = fieldOf(declaredField);
	const type = isProperty(property)
		? (rawTypeOf(property.type.schema) as { readonly type?: unknown }).type
		: "object";
	if (
		!isProperty(property) ||
		property.type.optional === true ||
		(type !== undefined &&
			type !== "string" &&
			type !== "number" &&
			type !== "integer")
	) {
		invalid(
			name,
			`The scope key "${key}" must be a required key holding a text or a number.`,
		);
	}
	return Object.freeze({ key, context });
}

/**
 * A repository of `entity` with the methods of `actions`: `findBy<Key>` for a
 * unique key (`id`, `options.unique`, a `unique` property), giving the entity
 * or `undefined`; `findManyBy<Key>` for any other key, giving a list;
 * `create`, `update`, `delete`, `restore` (soft deletion only), `increment`, `patch`, `count`, and the queries `findMany`,
 * `exists`, `findPage` and `findCursor`, and `forEachPage`, which walks the
 * pages of a cursor query, resumably. Every method is async and reads and writes through `provider`
 * (a new {@link inMemoryProvider} by default), which gets the variables of
 * `environmentDependencies` as `context.env`. The repository can be a
 * dependency of a use case, and {@link RepositoryOf} extends it with a class.
 *
 * @throws {@link InvalidRepositoryDeclaration} when `entity` is not an entity class made by `entityOf`, or a setting (`actions`, `deletion`, `scans`, `indexes`...) is not valid.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
 *
 * class User extends entityOf(
 * 	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
 * 	{ unique: ["email"] },
 * ) {}
 *
 * const Users = repositoryOf({
 * 	entity: User,
 * 	actions: ["findByEmail", "create"],
 * });
 *
 * await Users.create({ name: "Ana", email: "ana@example.com" });
 * const ana = await Users.findByEmail("ana@example.com"); // User | undefined
 * ```
 */
export function repositoryOf<
	Entity extends AnyRepositoryEntity,
	const Actions extends readonly RepositoryAction<Entity>[],
	const Environment extends EnvironmentDependencies | undefined = undefined,
	const Capabilities extends ProviderCapabilities = { readonly keyset: true },
	const Scope extends RepositoryScope | undefined = undefined,
>(
	settings: RepositorySettings<
		Entity,
		Actions,
		Environment,
		Capabilities,
		Scope
	>,
): DeclaredRepositoryOf<
	Entity,
	Actions,
	MergedEnvironment<Environment>,
	ProviderKeyset<{ readonly capabilities: Capabilities }>,
	Scope
> {
	const { entity, actions, environmentDependencies } = settings ?? {};
	if (!isEntityClass(entity) || !(EntityUniqueKeys in entity)) {
		invalid("repositoryOf", "Expected an entity class made by entityOf.");
	}
	const name = `${recordNameOf(entity)}Repository`;
	assertPreviousNames(entity);
	const deletion = settings.deletion ?? "hard";
	if (deletion !== "hard" && deletion !== "soft") {
		invalid(name, 'Expected deletion to be "hard" or "soft".');
	}
	const scans = settings.scans ?? "allow";
	if (scans !== "allow" && scans !== "warn" && scans !== "reject") {
		invalid(name, 'Expected scans to be "allow", "warn" or "reject".');
	}
	const provider = (settings.provider ??
		inMemoryProvider()) as IRepositoryProvider;
	if (!Array.isArray(actions) || actions.length === 0) {
		invalid(name, "Expected a list of actions.");
	}
	if (
		environmentDependencies !== undefined &&
		!isEnvironment(environmentDependencies) &&
		!(
			Array.isArray(environmentDependencies) &&
			environmentDependencies.every(isEnvironment)
		)
	) {
		invalid(name, "Expected environments made by environmentOf.");
	}

	const relations = relationsOf(name, entity, settings.relations);
	const parents = parentsOf(name, entity, settings.parents);
	if (
		Object.keys(parents).length > 0 &&
		(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
	) {
		const needs = [
			"findOne",
			"findMany",
			deletion === "soft" ? "update" : "remove",
		] as const;
		for (const need of needs) {
			if (typeof provider?.[need] !== "function") {
				invalid(
					name,
					`The provider has no "${need}", which a delete of its parents needs.`,
				);
			}
		}
	}
	const indexes = indexesOf(
		name,
		entity,
		withFormulaIndexes(name, entity, settings.indexes),
	);
	const text = textOf(name, entity, settings.text);
	for (const [index, { startsWith }] of Object.entries(indexes)) {
		if (startsWith !== undefined && !text.includes(startsWith)) {
			invalid(
				name,
				`The index "${index}" serves the start of "${startsWith}", which the option text does not have: add it, { text: ["${startsWith}"] }.`,
			);
		}
	}
	const isBound =
		settings.provider !== undefined &&
		(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot";
	const searched = searchIndexOf(indexes);
	if (searched !== undefined && isBound) {
		assertSearching(name, provider);
	}
	if (isBound) assertLocalizedIndexes(name, entity, indexes, provider);
	const scope = scopeOf(name, entity, settings.scope);
	checkRepositoryRequirements(
		name,
		recordNameOf(entity),
		formulaPlanOf(entity),
		{ tenant: scope !== undefined, deletion },
	);
	if (
		scope !== undefined &&
		(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
	) {
		assertScopes(name, provider);
	}
	assertNotEncrypted(name, entity, {
		actions,
		indexes,
		text,
		parents,
		scope: scope?.key,
	});
	const { audit: isAudited = false } = settings;
	if (typeof isAudited !== "boolean") {
		invalid(name, "Expected audit to be a boolean.");
	}
	const isLog = isAppendOnly(entity);
	const refusal = isLog
		? appendOnlyRefusal(recordNameOf(entity), {
				actions,
				audit: isAudited,
				hasParents: Object.keys(parents).length > 0,
			})
		: undefined;
	if (refusal !== undefined) invalid(name, refusal);
	const unique = entity[EntityUniqueKeys];
	for (const [key, { per }] of Object.entries(sequencesOf(entity) ?? {})) {
		if (unique.includes(key) && per !== undefined && per !== scope?.key) {
			invalid(
				name,
				`"${key}" is counted per "${per}", so two ${recordNameOf(entity)} may hold the same number: take it out of unique.`,
			);
		}
	}
	const methods = new Map<string, readonly [string, Method]>();
	for (const key of Object.keys(entity.blueprint.properties)) {
		const suffix = capitalize(key);
		if (unique.includes(key)) {
			methods.set(`findBy${suffix}`, ["findBy", findBy(key)]);
		} else {
			methods.set(`findManyBy${suffix}`, ["findManyBy", findManyBy(key)]);
		}
	}
	methods.set("create", ["create", create]);
	methods.set("update", ["update", update]);
	methods.set("delete", ["delete", remove]);
	methods.set("restore", ["restore", restore]);
	methods.set("count", ["count", count]);
	methods.set("aggregate", ["aggregate", aggregate]);
	methods.set("search", ["search", search]);
	methods.set("findMany", ["findMany", findMany]);
	methods.set("exists", ["exists", exists]);
	methods.set("findPage", ["findPage", findPage]);
	methods.set("findCursor", ["findCursor", findCursor]);
	methods.set("explain", ["explain", explain]);
	methods.set("increment", ["increment", increment]);
	methods.set("patch", ["patch", patch]);
	for (const many of MANY) methods.set(many, [many, writingMany(many)]);
	methods.set("forEachPage", ["forEachPage", forEachPage]);

	class DeclaredRepository extends AbstractRepository<
		Entity,
		Actions,
		MergedEnvironment<Environment>
	> {}

	for (const name_ of new Set<unknown>(actions)) {
		const method = typeof name_ === "string" ? methods.get(name_) : undefined;
		if (!method)
			invalid(
				name,
				unknownAction(recordNameOf(entity), String(name_), methods),
			);
		const [kind, implementation] = method;
		if (kind === "restore" && deletion !== "soft") {
			invalid(name, '"restore" needs deletion to be "soft".');
		}
		// A provider of `providersOf` is checked by the application binding it.
		if (
			kind === "create" &&
			settings.provider !== undefined &&
			(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
		) {
			assertGeneratedIds(name, entity, provider);
			assertSequences(name, entity, provider);
		}
		// A provider of `providersOf` may only exist once an application starts.
		if (
			kind === "findCursor" &&
			settings.provider !== undefined &&
			(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot" &&
			provider.capabilities?.keyset !== true
		) {
			invalid(
				name,
				'"findCursor" needs a provider that reads by cursor (capabilities.keyset).',
			);
		}
		if (
			kind === "aggregate" &&
			settings.provider !== undefined &&
			(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
		) {
			assertAggregating(name, provider);
		}
		if (kind === "search" && searched === undefined) {
			invalid(
				name,
				'"search" needs an index with search: { where: [], search: [keys] }, which the formula searchable gives.',
			);
		}
		if (isManyAction(kind)) {
			const refusal = manyRefusalOf(entity, kind);
			if (refusal !== undefined) invalid(name, refusal);
			if (
				settings.provider !== undefined &&
				(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
			) {
				assertWritesMany(name, kind, provider);
			}
		}
		if (kind === "patch") {
			const refusal = patchRefusalOf(entity);
			if (refusal !== undefined) invalid(name, refusal);
			if (
				settings.provider !== undefined &&
				(provider as { readonly [Kind]?: unknown })[Kind] !== "provider-slot"
			) {
				assertPatching(name, provider);
			}
		}
		const needs =
			deletion === "soft" && kind === "delete"
				? (["findOne", "update"] as const)
				: (NEEDS[kind] ?? []);
		for (const need of needs) {
			if (typeof provider?.[need] !== "function") {
				invalid(name, `The provider has no "${need}" for "${name_}".`);
			}
		}
		// An accessor, so that assigning the method says why it cannot be done.
		const getter = () => implementation;
		actionGetters.add(getter);
		Object.defineProperty(DeclaredRepository.prototype, name_ as string, {
			get: getter,
			set() {
				throw new RepositoryIsFrozen({
					source: name,
					details: { repository: name, member: String(name_) },
				});
			},
			configurable: false,
		});
	}
	Object.defineProperty(DeclaredRepository, "name", { value: name });
	if (scope !== undefined) {
		Object.defineProperty(DeclaredRepository.prototype, "scope", {
			get: () => scope,
		});
	}
	const state: RepositoryState = {
		name,
		entity,
		actions: Object.freeze([...new Set(actions as readonly string[])]),
		deletion,
		provider,
		explicitProvider: settings.provider !== undefined,
		environment: environmentDependencies,
		relations,
		parents,
		indexes,
		text,
		scans,
		scope,
		audit: isLog ? "log" : isAudited ? "writes" : undefined,
	};
	states.set(DeclaredRepository, state);
	const repository = frozenRepository(new DeclaredRepository());
	declareRepository(state, repository);

	return repository as unknown as DeclaredRepositoryOf<
		Entity,
		Actions,
		MergedEnvironment<Environment>,
		ProviderKeyset<{ readonly capabilities: Capabilities }>,
		Scope
	>;
}

/**
 * A repository of `Entity` with the methods of `Actions`, whose provider gets
 * `Environment` as `context.env`, e.g.
 * `RepositoryOf<typeof User, ["findById", "create"]>`.
 */
export type RepositoryOf<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment = Readonly<Record<never, never>>,
	Keyset extends boolean = true,
> = RepositoryType<Entity, Actions, Environment, Keyset>;

/**
 * The type of a repository `repositoryOf` made, from its declaration:
 * `RepositoryInstance<typeof Users>`. It is what `this.dependencies.users`
 * and `app.repositories.Users` are typed as, so a helper shared by use cases
 * can take the repository as a parameter without restating its actions.
 */
export type RepositoryInstance<Repository extends AnyRepository> = Repository;

/**
 * The class of `repository`, to extend: its instances share the entity,
 * actions, provider and environment of `repository`, e.g.
 * `class UsersRepository extends RepositoryOf(Users) { findActive() {...} }`,
 * where `super.create(user)` calls the action of `Users`.
 */
export function RepositoryOf<Repository extends AnyRepository>(
	repository: Repository,
): new () => Repository {
	if (!isRepository(repository)) {
		invalid("RepositoryOf", "Expected a repository made by repositoryOf.");
	}
	return repository.constructor as new () => Repository;
}

/** Whether `value` is a repository, made by `repositoryOf` or extending one. */
export function isRepository(value: unknown): value is AnyRepository {
	return value instanceof AbstractRepository;
}
