import {
	EntitySettings,
	Exception,
	type ILogger,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
	TenantMismatch,
} from "@afora/core";
import type {
	IRepositoryProvider,
	ProviderQuery,
	QueryOperator,
	RangeCondition,
	RepositoryContext,
	RepositoryData,
	TextCondition,
} from "@afora/core/adapters";
import {
	localizedPathOf,
	matchesQuery,
	parseWhere,
	prefixRangeOf,
	rowMatcherOf,
	selectRows,
	sequenceCounterOf,
	sequenceNumberOf,
	valueAt,
} from "@afora/core/adapters";
import { type DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import {
	BatchGetCommand,
	DeleteCommand,
	DynamoDBDocumentClient,
	GetCommand,
	PutCommand,
	QueryCommand,
	TransactWriteCommand,
	type TransactWriteCommandInput,
	UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { type BatchGetPage, batchGetAll, type ItemKey } from "./batch";
import {
	byteLength,
	compareKeys,
	counterKey,
	entityPk,
	exactNumber,
	foldedOrderOf,
	foldedRangeOf,
	indexPartitionOf,
	indexSortKeyOf,
	isPresent,
	legacyUniquePk,
	MAX_PARTITION_KEY_BYTES,
	MAX_SORT_KEY_BYTES,
	markerOf,
	markersOf,
	readNumber,
	SCOPED_MARKERS,
	type SortKeyRange,
	sameRead,
	scopedMarkersOf,
	scopedUniquePk,
	sortKeyRangeOf,
	storable,
	tenantOfMarkers,
	uniquePk,
	valueOfAttribute,
} from "./encoding";
import { backoffOf, writeFailureOf } from "./errors";
import {
	DynamoDbDuplicateInTenant,
	DynamoDbLimitExceeded,
	DynamoDbRetriesExhausted,
} from "./exceptions";
import { patchOver } from "./patch";

export interface DynamoDbProviderOptions {
	/** The name of the table: string keys `pk` (partition) and `sk` (sort). */
	readonly table: string;
	/** A `DynamoDBClient`, or a `DynamoDBDocumentClient` made from one. */
	readonly client: DynamoDBClient | DynamoDBDocumentClient;
	/**
	 * Where retries (`debug`, `dynamodb.retry`) and errors that are not
	 * afora's own (`warn`, `dynamodb.error`) are told, and so is an index write of an
	 * `increment` that failed once the increment was applied (`warn`,
	 * `dynamodb.indexes`, not thrown); an application's
	 * `ILogger` fits. Nothing is logged without it.
	 */
	readonly logger?: Pick<ILogger, "debug" | "warn">;
	/**
	 * How often a request DynamoDB refuses for now is sent again: keys left
	 * unprocessed by `BatchGetItem`, transactions cancelled by a conflicting
	 * one, writes that lost a race. Defaults to 10 attempts, from 25 ms.
	 */
	readonly retry?: {
		readonly attempts?: number;
		readonly baseDelayMs?: number;
	};
	/**
	 * The GSIs that serve the declared `indexes` of repositories, by
	 * position: the first index a repository declares is served by the first
	 * GSI, keys `<name>pk` and `<name>sk` (strings, projection `ALL`). A
	 * repository declares at most as many indexes as there are names.
	 * Defaults to `["gsi1", "gsi2", "gsi3", "gsi4", "gsi5"]`; `false` for a
	 * table without them, whose reads by an index query the partition.
	 */
	readonly indexes?: false | readonly string[];
	/**
	 * The keys of a table written by another provider (a hand-written one),
	 * read and moved while the application adopts the package: reads look at
	 * both layouts, writes go to the current keys and delete the legacy items
	 * in the same transaction, and `app.migrate({ mode: "apply" })` moves the
	 * rest. Remove it once `legacyRemaining` gives 0 for every repository.
	 * See "Adopting a table written by hand" in the README.
	 */
	readonly legacy?: DynamoDbLegacyLayout;
}

/**
 * The layout of a table written by hand: the entity of `id` at
 * `{ pk: entityPk(context), sk: id }` with its value in `data`, and the
 * marker of a unique value at `{ pk: markerPk(context, key), sk:
 * markerSk(value) }` with the `id` holding it.
 */
export interface DynamoDbLegacyLayout {
	/** The partition of the entities of a repository, e.g. `E#${recordNameOf(context.entity)}`. */
	readonly entityPk: (context: RepositoryContext) => string;
	/** The sort key of the marker of a unique value, e.g. `String(value)`. */
	readonly markerSk: (value: unknown) => string;
	/**
	 * The partition of the markers of `key`. Defaults to `U#<name>#<key>`
	 * for an `entityPk` of `E#<name>`.
	 */
	readonly markerPk?: (context: RepositoryContext, key: string) => string;
}

/** The GSIs of the table when the option leaves them out. */
const DEFAULT_GSIS = ["gsi1", "gsi2", "gsi3", "gsi4", "gsi5"] as const;

/**
 * The provider of `dynamoDbProvider`: it reads by cursor, honors expected
 * versions, increments and patches atomically, leaves expired records out, keeps the
 * tenants of scoped repositories apart and numbers sequences. It has no
 * transactions: DynamoDB only writes up to 100 items at once, without reads
 * in between.
 */
export type DynamoDbProvider = IRepositoryProvider & {
	readonly capabilities: {
		readonly keyset: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly patch: true;
		readonly expiry: true;
		readonly scopes: true;
		/** Unique and increasing; a `create` that fails may leave a gap. */
		readonly sequences: true;
		/** `true` unless the option `indexes` is `false`. */
		readonly indexes: boolean;
		/** Queries and indexes over one language of a localized field. */
		readonly localized: true;
		/**
		 * The operators of `where` it serves: on the `orderBy` of the declared
		 * index that serves the query, or beside `id` or a unique key.
		 */
		readonly operators: readonly QueryOperator[];
	};
	/**
	 * DynamoDB has no schema to change: this writes the index attributes of
	 * the items that lack them or hold stale ones (written before an index
	 * was declared), which `app.migrate({ mode: "apply" })` calls before its
	 * backfill (the plan it gives is not needed). With the option `legacy`, it
	 * first moves the entities still in the legacy layout, and deletes the
	 * legacy markers no entity holds any more. For a scoped repository, it
	 * moves the markers written before its scope, or for another one, to the
	 * tenant of each row. See the README.
	 */
	migrate(context?: RepositoryContext, plan?: unknown): Promise<void>;
	/**
	 * With the option `legacy`: how many entities of the repository are
	 * still in the legacy layout. `app.migrate({ mode: "apply" })` moves them;
	 * once every repository gives 0, the option can be removed.
	 */
	legacyRemaining?(context: RepositoryContext): Promise<number>;
};

type DuplicateError = InstanceType<typeof DynamoDbDuplicateInTenant>;

type TransactItem = NonNullable<
	TransactWriteCommandInput["TransactItems"]
>[number];

/** A condition of a write, with its names and values. */
interface Condition {
	readonly ConditionExpression: string;
	readonly ExpressionAttributeNames?: Record<string, string>;
	readonly ExpressionAttributeValues?: Record<string, unknown>;
}

/** An entity as an item: its value in `data`, its markers in `m`. */
interface EntityItem {
	readonly pk: string;
	readonly sk: string;
	readonly data: Record<string, unknown>;
	/** `markersOf(data)` (`scopedMarkersOf` with a scope), which writes condition on. */
	readonly m?: string;
	/** The keys of the item in the GSIs of its declared indexes (`gsi1pk`, `gsi1sk`...). */
	readonly [gsiKey: string]: unknown;
}

/** A declared index of a repository, with the GSI that serves it. */
interface IndexLayout {
	readonly name: string;
	readonly gsi: string;
	readonly where: readonly string[];
	readonly orderBy?: string;
	/** The key whose folded text the sort key holds. */
	readonly startsWith?: string;
	/** A key of its `where` is sensitive: the partition key holds a hash of the values. */
	readonly hashed: boolean;
}

/** The most items of one `TransactWriteItems`. */
const TRANSACTION_LIMIT = 100;

const SOURCE = "dynamodb";

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: SOURCE,
		details: { reason },
	});
}

function isMembership(
	condition: unknown,
): condition is { readonly in: readonly unknown[] } {
	return (
		typeof condition === "object" &&
		condition !== null &&
		!Array.isArray(condition) &&
		Object.keys(condition).length === 1 &&
		Array.isArray((condition as { in?: unknown }).in)
	);
}

/** The operators of `where` the provider serves. */
const OPERATORS: readonly QueryOperator[] = Object.freeze([
	"gt",
	"gte",
	"lt",
	"lte",
	"not",
	"or",
	"startsWith",
]);

/** A query as it finds its rows: `where` holds the values, by equality and `in`. */
interface LookupQuery extends ProviderQuery {
	readonly ranges: ReadonlyMap<string, RangeCondition>;
	/** The folded text the value of a key starts with, by key. */
	readonly prefixes: ReadonlyMap<string, string>;
	/** The operators `asked` has that find no rows, and only filter those found: `not` and `or`. */
	readonly filters: readonly QueryOperator[];
	/** The `where` given, which the rows read are filtered by. */
	readonly asked: ProviderQuery["where"];
}

/**
 * `query` without the missing values (`undefined` or `null`) of its `in`
 * lists and with its operators apart, or `undefined` when a missing value given in
 * `where` leaves no row to match.
 */
function presentQuery(
	{ entity, name }: RepositoryContext,
	query: ProviderQuery,
): LookupQuery | undefined {
	const prefixes = new Map<string, string>();
	const ranges = new Map<string, RangeCondition>();
	const where: Record<string, unknown> = {};
	const filters = new Set<QueryOperator>();
	const impossible = ({ kind }: { readonly kind: string }) =>
		kind === "nothing";
	const { all, any } = parseWhere(entity, query.where);
	for (const conditions of [all, ...(any ?? [])]) {
		for (const [key, { kind, ...condition }] of conditions) {
			if (kind !== "text" || (condition as TextCondition).match !== "contains")
				continue;
			throw new InvalidRepositoryQuery({
				source: name,
				details: {
					reason: `DynamoDB does not serve "contains" ("${key}"), which no index finds: search the start of the text with "startsWith", or in a store made for it.`,
				},
			});
		}
	}
	if (any !== undefined) {
		if (any.every((branch) => [...branch.values()].some(impossible)))
			return undefined;
		filters.add("or");
	}
	for (const [key, condition] of all) {
		if (condition.kind === "nothing") return undefined;
		if (condition.kind === "not") {
			filters.add("not");
			continue;
		}
		if (condition.kind === "range") ranges.set(key, condition);
		else if (condition.kind === "text") {
			if (condition.exact) ranges.set(key, prefixRangeOf(condition.value));
			else prefixes.set(key, condition.value);
		} else
			where[key] =
				condition.kind === "in" ? { in: condition.values } : condition.value;
	}
	return {
		...query,
		...(query.where === undefined ? {} : { where }),
		ranges,
		prefixes,
		filters: [...filters],
		asked: query.where,
	};
}

/** The rows of `rows` that `query` asks for, ordered and paged. */
const selected = (
	context: RepositoryContext,
	rows: readonly RepositoryData[],
	{
		ranges: _,
		prefixes: _prefixes,
		filters: _filters,
		asked,
		...query
	}: LookupQuery,
): RepositoryData[] =>
	selectRows(
		rows,
		{ ...query, where: asked },
		expiryKeyOf(context),
		context.entity,
	);

/** Whether a row read is one `query` asks for. */
const matcherOf = (
	context: RepositoryContext,
	{
		ranges: _,
		prefixes: _prefixes,
		filters: _filters,
		asked,
		...query
	}: LookupQuery,
): ((row: RepositoryData) => boolean) =>
	rowMatcherOf(context, { ...query, where: asked });

/** The key holding the expiry of the entities of `context`, on any version of `@afora/core`. */
const expiryKeyOf = (context: RepositoryContext): string | undefined =>
	(context as { readonly expiry?: { readonly key: string } }).expiry?.key;

/** The unique keys enforced with markers: every one but `id`, the sort key. */
const markedKeys = (context: RepositoryContext): readonly string[] =>
	context.unique.filter((key) => key !== "id");

/** Whether the unique `key` of `context` holds inside each tenant, not in the table. */
const isTenantKey = (context: RepositoryContext, key: string): boolean =>
	context.scope !== undefined && context.scope.key !== key;

/** The partition of the markers of `key` for a row whose tenant is `tenant`. */
const markerPkOf = (
	context: RepositoryContext,
	key: string,
	tenant: unknown,
): string =>
	context.scope !== undefined && isTenantKey(context, key)
		? scopedUniquePk(context.name, key, { key: context.scope.key, tenant })
		: uniquePk(context.name, key);

/** `markersOf(data)` as `context` writes it. */
const markersIn = (
	context: RepositoryContext,
	data: Readonly<Record<string, unknown>>,
): string =>
	context.scope === undefined
		? markersOf(data, markedKeys(context))
		: scopedMarkersOf(data, markedKeys(context), {
				key: context.scope.key,
				tenant: data[context.scope.key],
			});

/** The markers of the present unique values of `data`, by key, as `context` writes them. */
function wantedMarkers(
	context: RepositoryContext,
	data: Readonly<Record<string, unknown>>,
): Map<string, ItemKey> {
	const tenant = context.scope && data[context.scope.key];
	return new Map(
		markedKeys(context)
			.filter((key) => isPresent(data[key]))
			.map((key) => [
				key,
				{ pk: markerPkOf(context, key, tenant), sk: markerOf(data[key]) },
			]),
	);
}

/**
 * The markers `item` holds, by key: those of its tenant when a scoped
 * repository wrote it, else those of the table, as in an item written before
 * its repository was scoped. Its next write then moves them.
 */
function heldMarkers(
	context: RepositoryContext,
	item: EntityItem,
): Map<string, ItemKey> {
	const scoped = tenantOfMarkers(item.m);
	return new Map(
		markedKeys(context)
			.filter((key) => isPresent(item.data[key]))
			.map((key) => [
				key,
				{
					pk:
						scoped === undefined || key === scoped.key
							? uniquePk(context.name, key)
							: scopedUniquePk(context.name, key, scoped),
					sk: markerOf(item.data[key]),
				},
			]),
	);
}

/** Whether the entity of `context` has `encrypted` keys. */
const encrypts = ({ entity }: RepositoryContext): boolean =>
	(
		entity as unknown as {
			readonly [EntitySettings]?: { readonly encryption?: object };
		}
	)[EntitySettings]?.encryption !== undefined;

/**
 * The markers `item` was written with of keys that are no longer unique, for
 * an entity with `encrypted` keys: one that was unique before it was
 * encrypted has its value in clear there, and in `m`.
 */
function markersLeft(context: RepositoryContext, item: EntityItem): ItemKey[] {
	if (item.m === undefined || !encrypts(context)) return [];
	const scoped = tenantOfMarkers(item.m);
	const held = JSON.parse(item.m);
	const markers = (scoped === undefined ? held : held[2]) as
		| Readonly<Record<string, string>>
		| undefined;
	const marked = markedKeys(context);
	return Object.entries(markers ?? {})
		.filter(([key]) => !marked.includes(key))
		.map(([key, sk]) => ({
			pk:
				scoped === undefined || key === scoped.key
					? uniquePk(context.name, key)
					: scopedUniquePk(context.name, key, scoped),
			sk,
		}));
}

const sameKey = (a: ItemKey | undefined, b: ItemKey | undefined): boolean =>
	a?.pk === b?.pk && a?.sk === b?.sk;

/**
 * A value the stored data must still hold; with `true`, or lack. Without a
 * key, the whole of the data.
 */
type Equal = readonly [
	key: string | undefined,
	value: unknown,
	orAbsent?: boolean,
];

/**
 * The key of `app.migrate` for a write that expects the row it read, as
 * `@afora/core` names it: in `capabilities`, and in the options of `update`.
 */
const EXPECTED_ROW: unique symbol = Symbol.for(
	"afora.repository.expectedRow",
) as never;

/** The condition that the stored row is of the tenant of the call, when it has one. */
const tenantEqual = ({
	scope,
}: RepositoryContext): readonly (readonly [string, unknown])[] =>
	scope?.value === undefined ? [] : [[scope.key, scope.value]];

/** Throws `TenantMismatch` when `data`, a stored row, is of another tenant than the call. */
function assertTenant(
	{ name, scope }: RepositoryContext,
	data: RepositoryData,
): void {
	if (scope?.value === undefined || data[scope.key] === scope.value) return;
	throw new TenantMismatch({
		source: name,
		details: { key: scope.key, id: data.id as string },
	});
}

/**
 * Throws `InvalidRepositoryDeclaration` when a call cannot write `item`
 * without losing its markers: they were written with a scope the repository
 * does not have, or with another one. `app.migrate` (a scope with no value)
 * moves them.
 */
function assertMarkers(context: RepositoryContext, item: EntityItem): void {
	const { name, scope } = context;
	const held = tenantOfMarkers(item.m);
	if (held === undefined) return;
	const refuse = (reason: string): never => {
		throw new InvalidRepositoryDeclaration({
			source: name,
			details: { reason },
		});
	};
	if (scope === undefined)
		refuse(
			`The row holds its unique values by "${held.key}", from a repository with a scope: write it through that one, as "${name}" has no scope.`,
		);
	else if (scope.value !== undefined && scope.key !== held.key)
		refuse(
			`The row holds its unique values by "${held.key}", and the scope of "${name}" is "${scope.key}": run app.migrate({ mode: "apply" }) before the application takes requests.`,
		);
}

/**
 * Whether the markers of `item` are not those of the tenant it holds. A row
 * without a tenant is left to the write that fills it.
 */
function isUnmoved({ scope }: RepositoryContext, item: EntityItem): boolean {
	if (scope === undefined || !isPresent(item.data[scope.key])) return false;
	const held = tenantOfMarkers(item.m);
	return (
		held?.key !== scope.key ||
		markerOf(held.tenant) !== markerOf(item.data[scope.key])
	);
}

/** The most items a page that filters its rows asks for. */
const MAX_PAGE = 1000;

/**
 * How many items to read next, for `missing` rows more, after `matched` of
 * the `read` ones did and the last page asked for `size`: as many as those
 * rows should take, growing at most twofold, so that a filter few rows match
 * does not take a request for each few items.
 */
const nextSize = (
	missing: number,
	size: number,
	read: number,
	matched: number,
): number =>
	Math.max(
		missing,
		Math.min(
			MAX_PAGE,
			size * 2,
			matched === 0 ? MAX_PAGE : Math.ceil((missing * read) / matched),
		),
	);

const NEW_ITEM: Condition = { ConditionExpression: "attribute_not_exists(pk)" };

/**
 * The item still holds the markers `m` (no write moved them since it was
 * read) and, for each of `equal`, the value given.
 */
function unchanged(
	m: string | undefined,
	equal: readonly Equal[] = [],
): Condition {
	const names: Record<string, string> = { "#m": "m" };
	const values: Record<string, unknown> = {};
	const parts = [
		"attribute_exists(pk)",
		m === undefined ? "attribute_not_exists(#m)" : "#m = :m",
	];
	if (m !== undefined) values[":m"] = m;
	equal.forEach(([key, value, orAbsent], index) => {
		names["#data"] = "data";
		values[`:e${index}`] = value;
		if (key === undefined) {
			parts.push(`#data = :e${index}`);
			return;
		}
		names[`#e${index}`] = key;
		// `orAbsent`: a key the item never stored counts as the value.
		parts.push(
			orAbsent === true
				? `(#data.#e${index} = :e${index} OR attribute_not_exists(#data.#e${index}))`
				: `#data.#e${index} = :e${index}`,
		);
	});
	return {
		ConditionExpression: parts.join(" AND "),
		ExpressionAttributeNames: names,
		...(Object.keys(values).length > 0
			? { ExpressionAttributeValues: values }
			: {}),
	};
}

/** The GSIs named by the option `indexes`, or `false` for a table without them. */
function gsisOf(
	option: DynamoDbProviderOptions["indexes"],
): false | readonly string[] {
	if (option === undefined) return DEFAULT_GSIS;
	if (option === false) return false;
	if (
		!Array.isArray(option) ||
		!option.every((name) => typeof name === "string" && name.length > 0) ||
		new Set(option).size !== option.length
	)
		invalid(
			"Expected indexes to be false or a list of distinct GSI names, one for each index a repository may declare.",
		);
	return Object.freeze([...option]);
}

/** The option `legacy`, checked. */
function legacyOf(
	option: DynamoDbProviderOptions["legacy"],
): DynamoDbLegacyLayout | undefined {
	if (option === undefined) return undefined;
	if (
		typeof option !== "object" ||
		option === null ||
		typeof option.entityPk !== "function" ||
		typeof option.markerSk !== "function" ||
		(option.markerPk !== undefined && typeof option.markerPk !== "function")
	)
		invalid(
			"Expected legacy to be { entityPk(context), markerSk(value), markerPk?(context, key) }.",
		);
	return option;
}

/** The attributes holding the keys of an item in `gsi`. */
const gsiAttributes = (gsi: string) =>
	({ pk: `${gsi}pk`, sk: `${gsi}sk` }) as const;

export function documentClientOf(
	client: DynamoDbProviderOptions["client"],
): DynamoDBDocumentClient {
	if (client instanceof DynamoDBDocumentClient) return client;
	return DynamoDBDocumentClient.from(client as DynamoDBClient, {
		marshallOptions: { removeUndefinedValues: true },
	});
}

/**
 * A repository provider on one DynamoDB table shared by every entity:
 *
 * - entity: `pk = E#<context.name>`,       `sk = <id>`,             `data`, `m`
 * - marker: `pk = U#<context.name>#<key>`, `sk = <encoded value>`,  `id`
 *   (`pk = T#<[name, key, scope key, tenant]>` in a scoped repository)
 * - counter: `pk = S#<[context.name, counter]>`, `sk = "n"`,              `n`
 *
 * Unique keys other than `id` are enforced with marker items written in the
 * same transaction as the entity. Reads get their candidates by `id`, through
 * the marker of a unique key, or by querying the partition of the repository,
 * then filter, order and page them as `inMemoryProvider` does. See the
 * package README for the layout and its limits.
 */
export function dynamoDbProvider(
	options: DynamoDbProviderOptions,
): DynamoDbProvider {
	if (
		!options ||
		typeof options !== "object" ||
		typeof options.table !== "string" ||
		options.table.length === 0 ||
		typeof options.client !== "object" ||
		options.client === null ||
		typeof (options.client as { send?: unknown }).send !== "function"
	)
		invalid(
			"Expected { table, client } with a table name and a DynamoDBClient.",
		);
	const { table: TableName, logger } = options;
	const attempts = Math.max(1, options.retry?.attempts ?? 10);
	const baseDelayMs = Math.max(0, options.retry?.baseDelayMs ?? 25);
	const db = documentClientOf(options.client);
	const gsis = gsisOf(options.indexes);
	const legacy = legacyOf(options.legacy);
	const sleep = (ms: number) =>
		new Promise<void>((resolve) => setTimeout(resolve, ms));

	const exhausted = (context: RepositoryContext, operation: string): never => {
		throw new DynamoDbRetriesExhausted({
			source: context.name,
			details: { operation, attempts },
		});
	};

	const notFound = (context: RepositoryContext, id: string) =>
		new RepositoryEntityNotFound({ source: context.name, details: { id } });

	const uniqueViolation = (context: RepositoryContext, key: string) =>
		new RepositoryUniqueViolation({ source: context.name, details: { key } });

	const sortKey = (context: RepositoryContext, sk: string): string => {
		if (byteLength(sk) > MAX_SORT_KEY_BYTES) {
			throw new DynamoDbLimitExceeded({
				source: context.name,
				details: {
					reason: `A key of "${context.name}" takes more than ${MAX_SORT_KEY_BYTES} bytes, the most a DynamoDB sort key holds.`,
				},
			});
		}
		return sk;
	};

	const idOf = (context: RepositoryContext, data: RepositoryData): string => {
		if (typeof data.id !== "string" || data.id.length === 0)
			invalid(`An entity of "${context.name}" has no string id.`);
		return sortKey(context, data.id);
	};

	const entityKey = (context: RepositoryContext, id: string): ItemKey => ({
		pk: entityPk(context.name),
		sk: id,
	});

	/** `key`, checked to be one DynamoDB takes. */
	const markerKey = (context: RepositoryContext, key: ItemKey): ItemKey => {
		if (byteLength(key.pk) > MAX_PARTITION_KEY_BYTES) {
			throw new DynamoDbLimitExceeded({
				source: context.name,
				details: {
					reason: `The tenant of a row of "${context.name}" makes a partition key of more than ${MAX_PARTITION_KEY_BYTES} bytes, the most DynamoDB holds.`,
				},
			});
		}
		return { pk: key.pk, sk: sortKey(context, key.sk) };
	};

	// ── the markers of a repository that became scoped ──────────────────────

	/** The partitions of markers without a tenant known to be empty, or being asked for. */
	const emptied = new Map<string, Promise<boolean>>();

	/** Whether the partition `pk` is empty, asked once it is. */
	function isEmptied(pk: string): Promise<boolean> {
		const known = emptied.get(pk);
		if (known !== undefined) return known;
		const asked = db
			.send(
				new QueryCommand({
					TableName,
					KeyConditionExpression: "pk = :pk",
					ExpressionAttributeValues: { ":pk": pk },
					ConsistentRead: true,
					Limit: 1,
				}),
			)
			.then((page) => (page.Items ?? []).length === 0);
		emptied.set(pk, asked);
		asked.then(
			(empty) => empty || emptied.delete(pk),
			() => emptied.delete(pk),
		);
		return asked;
	}

	/**
	 * Throws `InvalidRepositoryDeclaration` for a call of a tenant while the
	 * repository has markers without one, from before its scope: their rows
	 * would not be found by their unique values, nor would those be held.
	 */
	async function assertMoved(context: RepositoryContext): Promise<void> {
		if (context.scope?.value === undefined) return;
		const keys = markedKeys(context).filter((key) => isTenantKey(context, key));
		const empty = await Promise.all(
			keys.map((key) => isEmptied(uniquePk(context.name, key))),
		);
		const left = keys.filter((_, index) => !empty[index]);
		if (left.length === 0) return;
		throw new InvalidRepositoryDeclaration({
			source: context.name,
			details: {
				reason: `"${context.name}" has rows from before its scope, whose unique values (${left.map((key) => `"${key}"`).join(", ")}) are not held by tenant: run app.migrate({ mode: "apply" }) before the application takes requests.`,
			},
		});
	}

	// ── the legacy layout ───────────────────────────────────────────────────

	/**
	 * The partition of the entities of `context` in the legacy layout, or
	 * `undefined` without the option `legacy` (or when it is the current one).
	 */
	function legacyPk(context: RepositoryContext): string | undefined {
		if (legacy === undefined) return undefined;
		const pk = legacy.entityPk(context);
		if (
			typeof pk !== "string" ||
			pk.length === 0 ||
			byteLength(pk) > MAX_PARTITION_KEY_BYTES
		)
			invalid(
				`The legacy entityPk of "${context.name}" is not a partition key DynamoDB takes.`,
			);
		return pk === entityPk(context.name) ? undefined : pk;
	}

	const legacyEntityKey = (
		context: RepositoryContext,
		id: string,
	): ItemKey | undefined => {
		const pk = legacyPk(context);
		return pk === undefined ? undefined : { pk, sk: id };
	};

	/** The partition of the legacy markers of `key`. */
	const legacyMarkerPk = (context: RepositoryContext, key: string): string => {
		const pk = legacyPk(context) as string;
		return legacy?.markerPk?.(context, key) ?? legacyUniquePk(pk, key);
	};

	/**
	 * The key of the legacy marker of `value`, or `undefined` without a legacy
	 * layout or when `markerSk` gives no key DynamoDB takes (the old provider
	 * could not have written it).
	 */
	function legacyMarkerKey(
		context: RepositoryContext,
		key: string,
		value: unknown,
	): ItemKey | undefined {
		if (legacy === undefined || legacyPk(context) === undefined)
			return undefined;
		const sk = legacy.markerSk(value);
		if (
			typeof sk !== "string" ||
			sk.length === 0 ||
			byteLength(sk) > MAX_SORT_KEY_BYTES
		)
			return undefined;
		return { pk: legacyMarkerPk(context, key), sk };
	}

	/** Whether `item` is in the legacy layout. */
	const isLegacy = (context: RepositoryContext, item: EntityItem): boolean =>
		item.pk !== entityPk(context.name);

	/** Whether the legacy partition of `context` holds an entity still. */
	async function legacyHolds(context: RepositoryContext): Promise<boolean> {
		const pk = legacyPk(context);
		if (pk === undefined) return false;
		const page = await db.send(
			new QueryCommand({
				TableName,
				KeyConditionExpression: "pk = :pk",
				ExpressionAttributeValues: { ":pk": pk },
				ConsistentRead: true,
				Limit: 1,
			}),
		);
		return (page.Items ?? []).length > 0;
	}

	// ── declared indexes ────────────────────────────────────────────────────

	/**
	 * By entity and declared indexes, which a repository keeps: a scoped one
	 * gives a new context to each call.
	 */
	const layouts = new WeakMap<
		object,
		WeakMap<object, readonly IndexLayout[]>
	>();

	/**
	 * The declared indexes of `context` with their GSIs, by position (none
	 * when the table has no GSIs). Throws `InvalidRepositoryDeclaration` when
	 * the repository declares more indexes than the table has GSIs.
	 */
	function layoutOf(context: RepositoryContext): readonly IndexLayout[] {
		const { entity, indexes } = context;
		if (gsis === false || indexes === undefined) return [];
		const ofEntity = layouts.get(entity) ?? new WeakMap();
		layouts.set(entity, ofEntity);
		const known = ofEntity.get(indexes);
		if (known) return known;
		const entries = Object.entries(indexes);
		if (entries.length > gsis.length)
			invalid(
				`"${context.name}" declares ${entries.length} indexes, more than the ${gsis.length} GSIs the DynamoDB provider serves them from (option indexes).`,
			);
		const sensitive: readonly string[] =
			(
				context.entity as {
					readonly options?: { readonly sensitive?: readonly string[] };
				}
			).options?.sensitive ?? [];
		const layout = Object.freeze(
			entries.map(([name, index], position) => {
				// The sort key holds the value: a sensitive one cannot order it.
				// One language of a localized field is as sensitive as the field.
				const isSensitive = (key: string): boolean =>
					sensitive.includes(localizedPathOf(context.entity, key)?.base ?? key);
				if (index.orderBy !== undefined && isSensitive(index.orderBy))
					invalid(
						`The index "${name}" of "${context.name}" orders by a sensitive key.`,
					);
				if (
					index.startsWith !== undefined &&
					sensitive.includes(index.startsWith)
				)
					invalid(
						`The index "${name}" of "${context.name}" searches a sensitive key.`,
					);
				return {
					name,
					gsi: gsis[position] as string,
					where: index.where,
					...(index.orderBy === undefined ? {} : { orderBy: index.orderBy }),
					...(index.startsWith === undefined
						? {}
						: { startsWith: index.startsWith }),
					hashed: index.where.some(isSensitive),
				};
			}),
		);
		ofEntity.set(indexes, layout);
		return layout;
	}

	const tooLong = (context: RepositoryContext, what: string, most: number) =>
		new DynamoDbLimitExceeded({
			source: context.name,
			details: {
				reason: `The ${what} of an index of "${context.name}" takes more than ${most} bytes, the most DynamoDB holds.`,
			},
		});

	/** The partition of `index` holding `values`, the values of its `where`. */
	function indexPk(
		context: RepositoryContext,
		index: IndexLayout,
		values: readonly unknown[],
	): string {
		const pk = indexPartitionOf(
			context.name,
			index.name,
			values.map(storable),
			index.hashed,
		);
		if (byteLength(pk) > MAX_PARTITION_KEY_BYTES)
			throw tooLong(context, "partition key", MAX_PARTITION_KEY_BYTES);
		return pk;
	}

	/** The sort key of `id` in `index`: its order value (missing: `null`) and the id. */
	function indexSk(
		context: RepositoryContext,
		index: IndexLayout,
		data: Readonly<Record<string, unknown>>,
		id: string,
	): string {
		const order =
			index.startsWith !== undefined
				? foldedOrderOf(valueAt(data, index.startsWith))
				: index.orderBy === undefined
					? undefined
					: (valueAt(data, index.orderBy) ?? null);
		const sk = indexSortKeyOf(order, id);
		if (byteLength(sk) > MAX_SORT_KEY_BYTES)
			throw tooLong(context, "sort key", MAX_SORT_KEY_BYTES);
		return sk;
	}

	/**
	 * The GSI attributes of the item of `data`: for each declared index whose
	 * `where` values are all present, its partition and sort keys. An index
	 * with a missing `where` value leaves the item out (no query finds a
	 * missing value); a missing `orderBy` value sorts first, as `selectRows`
	 * orders it.
	 */
	function indexAttributesOf(
		context: RepositoryContext,
		data: Readonly<Record<string, unknown>>,
	): Record<string, string> {
		const attributes: Record<string, string> = {};
		const id = data.id;
		if (typeof id !== "string") return attributes;
		for (const index of layoutOf(context)) {
			const values = index.where.map((key) => valueAt(data, key));
			if (!values.every(isPresent)) continue;
			const { pk, sk } = gsiAttributes(index.gsi);
			attributes[pk] = indexPk(context, index, values);
			attributes[sk] = indexSk(context, index, data, id);
		}
		return attributes;
	}

	/**
	 * Writes the GSI attributes `item` should hold, when they differ from
	 * those it holds: after an `increment` changed an indexed value, and in
	 * `migrate` for items written before an index was declared. Conditioned on
	 * the indexed values it was computed from: when another write changed
	 * them meanwhile, that write set (or will set) the attributes itself.
	 */
	async function syncIndexes(
		context: RepositoryContext,
		item: EntityItem,
	): Promise<void> {
		const layout = layoutOf(context);
		if (gsis === false || layout.length === 0) return;
		const { data } = item;
		const expected = indexAttributesOf(context, data);
		const names: Record<string, string> = {};
		const values: Record<string, unknown> = {};
		const set: string[] = [];
		const remove: string[] = [];
		gsis.forEach((gsi, position) => {
			const { pk, sk } = gsiAttributes(gsi);
			for (const [at, attribute] of [
				[`${position}p`, pk],
				[`${position}s`, sk],
			] as const) {
				if (expected[attribute] === item[attribute]) continue;
				names[`#g${at}`] = attribute;
				if (expected[attribute] === undefined) remove.push(`#g${at}`);
				else {
					values[`:g${at}`] = expected[attribute];
					set.push(`#g${at} = :g${at}`);
				}
			}
		});
		if (set.length === 0 && remove.length === 0) return;
		const conditions = ["attribute_exists(pk)"];
		const keys = new Set(
			layout.flatMap((index) => [
				...index.where,
				...(index.orderBy === undefined ? [] : [index.orderBy]),
				...(index.startsWith === undefined ? [] : [index.startsWith]),
			]),
		);
		[...keys].forEach((key, index) => {
			const value = valueAt(data, key);
			// One language of a localized field is read inside its map.
			const path = localizedPathOf(context.entity, key);
			const at = `#data.#k${index}${path ? `.#l${index}` : ""}`;
			const name = () => {
				names["#data"] = "data";
				names[`#k${index}`] = path?.base ?? key;
				if (path) names[`#l${index}`] = path.language;
			};
			if (!isPresent(value)) {
				name();
				values[":null"] = "NULL";
				conditions.push(
					`(attribute_not_exists(${at}) OR attribute_type(${at}, :null))`,
				);
			} else if (["string", "number", "boolean"].includes(typeof value)) {
				// Other values (objects) are not compared: the race is narrow.
				name();
				values[`:k${index}`] = value;
				conditions.push(`${at} = :k${index}`);
			}
		});
		try {
			await db.send(
				new UpdateCommand({
					TableName,
					Key: { pk: item.pk, sk: item.sk },
					UpdateExpression: [
						set.length > 0 ? `SET ${set.join(", ")}` : "",
						remove.length > 0 ? `REMOVE ${remove.join(", ")}` : "",
					]
						.join(" ")
						.trim(),
					ConditionExpression: conditions.join(" AND "),
					ExpressionAttributeNames: names,
					...(Object.keys(values).length > 0
						? { ExpressionAttributeValues: values }
						: {}),
				}),
			);
		} catch (error) {
			if (writeFailureOf(error)?.kind !== "condition") throw error;
		}
	}

	/**
	 * Brings the GSI keys of an item an `increment` or a `patch` just changed up to date,
	 * after the write was applied: it must never reject, as the caller
	 * would repeat a write that is already stored. A conflict repeats
	 * the index write only, from a fresh read of the row; a row that is gone has
	 * nothing left to repair (one soft-deleted or expired still holds its keys). Any other failure,
	 * or conflicts that outlast the attempts, are told through the logger and
	 * left for `app.migrate`, which writes the index keys again.
	 */
	async function syncIndexesAfter(
		operation: "increment" | "patch",
		context: RepositoryContext,
		id: string,
		applied: EntityItem,
	): Promise<void> {
		let item = applied;
		for (let attempt = 1; ; attempt++) {
			let reason: unknown;
			try {
				await syncIndexes(context, item);
				return;
			} catch (error) {
				if (attempt < attempts && writeFailureOf(error)?.kind === "conflict") {
					await sleep(backoffOf(attempt, baseDelayMs));
					try {
						const stored = await getItem(context, id);
						if (stored === undefined) return;
						item = stored;
						continue;
					} catch (reread) {
						reason = reread;
					}
				} else reason = error;
			}
			try {
				logger?.warn("dynamodb.indexes", {
					operation,
					repository: context.name,
					error: reason instanceof Error ? reason.name : String(reason),
					message: reason instanceof Error ? reason.message : undefined,
					hint: `The ${operation} was applied; the index keys of the item are stale. app.migrate repairs them.`,
				});
			} catch {
				// A logger that throws must not undo an applied write.
			}
			return;
		}
	}

	/**
	 * The item that says that every row of `context` has its folded text in
	 * `index`, as it is declared now. Its partition is one of its own, among
	 * those of the counters.
	 */
	const filledItem = (context: RepositoryContext, index: IndexLayout) => ({
		...counterKey(context.name, [
			"text",
			index.name,
			index.gsi,
			index.startsWith,
			...index.where,
		]),
		filled: true,
	});

	/** The partitions of `filledItem` this provider knows to be there. */
	const filled = new Set<string>();

	/**
	 * Refuses a search of the folded text of `index` while an item lacks it:
	 * the search would miss it without a word. Once per table the partition is
	 * read for one, unless `migrate`, which writes them, has said there is none.
	 */
	async function assertFilled(
		context: RepositoryContext,
		index: IndexLayout,
	): Promise<void> {
		const Item = filledItem(context, index);
		const { pk, sk } = Item;
		if (filled.has(pk)) return;
		const known = await db.send(
			new GetCommand({ TableName, Key: { pk, sk }, ConsistentRead: true }),
		);
		if (known.Item === undefined) {
			const keys = gsiAttributes(index.gsi);
			const holds = ({ data, ...item }: EntityItem) => {
				const expected = indexAttributesOf(context, data);
				return [keys.pk, keys.sk].every((key) => expected[key] === item[key]);
			};
			for await (const item of itemsOf(entityPk(context.name))) {
				if (holds(item)) continue;
				// An increment or a patch writes the keys right after the item.
				await sleep(backoffOf(1, baseDelayMs));
				const again = await getItem(context, item.sk);
				if (again === undefined || holds(again)) continue;
				throw new InvalidRepositoryQuery({
					source: context.name,
					details: {
						reason: `Items of "${context.name}" were stored before the index "${index.name}" kept the folded text of "${index.startsWith}", and a search would miss them: run app.migrate({ mode: "apply" }), which writes it.`,
					},
				});
			}
			try {
				await db.send(new PutCommand({ TableName, Item }));
			} catch {
				// Whoever may only read the table looks again in another process.
			}
		}
		filled.add(pk);
	}

	// ── reads ───────────────────────────────────────────────────────────────

	/**
	 * The entity of `id`: at its current key, else at its legacy one, else at
	 * its current key again, as a move between the first two reads (from the
	 * legacy key to the current one, in one transaction) leaves it at neither
	 * when they are read.
	 */
	async function getItem(
		context: RepositoryContext,
		id: string,
	): Promise<EntityItem | undefined> {
		const current = entityKey(context, id);
		const old = legacyEntityKey(context, id);
		for (const Key of old === undefined ? [current] : [current, old, current]) {
			const { Item } = await db.send(
				new GetCommand({ TableName, Key, ConsistentRead: true }),
			);
			if (Item) return Item as EntityItem;
		}
		return undefined;
	}

	/**
	 * The data stored for `item`, with every digit of its numbers, while it
	 * reads as `row`. DynamoDB adds in decimal, up to 38 digits, so an
	 * `increment` may leave more of them than a JavaScript number has, and a
	 * condition on what was read would never hold.
	 */
	async function exactly(
		{ pk, sk }: EntityItem,
		row: RepositoryData,
	): Promise<unknown> {
		const { Item } = await db.send(
			new GetItemCommand({
				TableName,
				Key: { pk: { S: pk }, sk: { S: sk } },
				ConsistentRead: true,
			}),
		);
		const data = Item?.data;
		return data !== undefined &&
			sameRead(valueOfAttribute(data, readNumber), row)
			? valueOfAttribute(data, exactNumber)
			: undefined;
	}

	const batchGet = (context: RepositoryContext, keys: readonly ItemKey[]) =>
		batchGetAll(keys, {
			table: TableName,
			attempts,
			baseDelayMs,
			send: (Keys) =>
				db.send(
					new BatchGetCommand({
						RequestItems: {
							[TableName]: { Keys: [...Keys], ConsistentRead: true },
						},
					}),
				) as Promise<BatchGetPage>,
			onRetry: (attempt, left) =>
				logger?.debug("dynamodb.retry", {
					operation: "BatchGetItem",
					repository: context.name,
					attempt,
					left,
				}),
			onExhausted: () => exhausted(context, "BatchGetItem"),
		});

	const keyText = (key: ItemKey): string => `${key.pk}\u0000${key.sk}`;

	/**
	 * The items at the current and the legacy key of each pair, in one
	 * `BatchGetItem`. `BatchGetItem` reads each key on its own, so a move
	 * between the two reads of a pair finds neither: the current keys of
	 * those pairs are read once more.
	 */
	async function getPairs(
		context: RepositoryContext,
		pairs: readonly (readonly [ItemKey | undefined, ItemKey | undefined])[],
	): Promise<Record<string, unknown>[]> {
		const keys = new Map<string, ItemKey>();
		for (const key of pairs.flat())
			if (key !== undefined) keys.set(keyText(key), key);
		const found = await batchGet(context, [...keys.values()]);
		const hit = new Set(
			found.map((item) => keyText(item as unknown as ItemKey)),
		);
		const again = new Map<string, ItemKey>();
		for (const [current, old] of pairs) {
			if (current === undefined || old === undefined) continue;
			if (!hit.has(keyText(current)) && !hit.has(keyText(old)))
				again.set(keyText(current), current);
		}
		if (again.size === 0) return found;
		return [...found, ...(await batchGet(context, [...again.values()]))];
	}

	/** The entities of `ids`, in the order of their sort keys, as a query gives them. */
	async function getMany(
		context: RepositoryContext,
		ids: readonly unknown[],
	): Promise<RepositoryData[]> {
		const unique = [
			...new Set(
				ids.filter(
					(id): id is string =>
						typeof id === "string" &&
						id.length > 0 &&
						byteLength(id) <= MAX_SORT_KEY_BYTES,
				),
			),
		];
		const items = (await getPairs(
			context,
			unique.map((id) => [
				entityKey(context, id),
				legacyEntityKey(context, id),
			]),
		)) as unknown as EntityItem[];
		return currentFirst(context, items)
			.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0))
			.map((item) => item.data);
	}

	/**
	 * `items` with one item per id: the current one when both layouts hold
	 * it (a move in flight is written in one transaction, so it never shows).
	 */
	function currentFirst(
		context: RepositoryContext,
		items: readonly EntityItem[],
	): EntityItem[] {
		const byId = new Map<string, EntityItem>();
		for (const item of items) {
			const known = byId.get(item.sk);
			if (
				known === undefined ||
				(isLegacy(context, known) && !isLegacy(context, item))
			)
				byId.set(item.sk, item);
		}
		return [...byId.values()];
	}

	const valuesOf = (condition: unknown): readonly unknown[] =>
		isMembership(condition) ? condition.in : [condition];

	/**
	 * The unique key of `where` whose markers give the rows of a query, if
	 * any. The markers of a scoped repository are found by tenant, so without
	 * one in `where` (a read over every tenant) they give none.
	 */
	const markedKeyOf = (
		context: RepositoryContext,
		where: NonNullable<ProviderQuery["where"]>,
	): string | undefined =>
		markedKeys(context).find(
			(key) =>
				where[key] !== undefined &&
				(!isTenantKey(context, key) ||
					isPresent(where[context.scope?.key as string])),
		);

	/** The ids the markers of `key` point to, for each value (in each tenant of `where`). */
	async function markedIds(
		context: RepositoryContext,
		key: string,
		where: NonNullable<ProviderQuery["where"]>,
	): Promise<unknown[]> {
		const tenants = isTenantKey(context, key)
			? valuesOf(where[context.scope?.key as string])
			: [undefined];
		const markers = await getPairs(
			context,
			tenants.flatMap((tenant) => {
				const pk = markerPkOf(context, key, tenant);
				const fits = byteLength(pk) <= MAX_PARTITION_KEY_BYTES;
				return valuesOf(where[key]).map((value) => {
					const sk = markerOf(value);
					return [
						fits && byteLength(sk) <= MAX_SORT_KEY_BYTES
							? { pk, sk }
							: undefined,
						legacyMarkerKey(context, key, value),
					] as const;
				});
			}),
		);
		return markers.map((marker) => marker.id);
	}

	/** Every item of the partition `pk`, page by page. */
	async function* itemsOf(pk: string): AsyncGenerator<EntityItem> {
		let ExclusiveStartKey: Record<string, unknown> | undefined;
		do {
			const page = await db.send(
				new QueryCommand({
					TableName,
					KeyConditionExpression: "pk = :pk",
					ExpressionAttributeValues: { ":pk": pk },
					ConsistentRead: true,
					ExclusiveStartKey,
				}),
			);
			for (const item of page.Items ?? []) yield item as EntityItem;
			ExclusiveStartKey = page.LastEvaluatedKey;
		} while (ExclusiveStartKey);
	}

	/**
	 * The rows of the partition of `context`, and of its legacy one, in id
	 * order. The legacy partition is read first: an entity moved while they
	 * are read is then in the one read or the other, never in neither.
	 */
	async function partition(
		context: RepositoryContext,
	): Promise<RepositoryData[]> {
		const items: EntityItem[] = [];
		const old = legacyPk(context);
		if (old !== undefined)
			for await (const item of itemsOf(old)) items.push(item);
		for await (const item of itemsOf(entityPk(context.name))) items.push(item);
		if (old === undefined) return items.map((item) => item.data);
		return currentFirst(context, items)
			.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0))
			.map((item) => item.data);
	}

	/** Whether `query` reads the partition in the order of its sort key, `id` ascending. */
	function inIdOrder(query: ProviderQuery): boolean {
		const orders = query.orderBy ?? [];
		if (orders.length === 0) return query.after === undefined;
		const [order] = orders;
		return (
			orders.length === 1 &&
			order?.key === "id" &&
			(order.direction ?? "asc") === "asc"
		);
	}

	/**
	 * The rows of a page of the partition read in the order of the sort key,
	 * as the walk of `app.migrate` and cursors by id read them: a `Query` from
	 * the `after` id (`sk > after`) with `Limit`, filtered in memory
	 * (`withDeleted`, `withExpired`, `where`) and continued until `limit` rows
	 * match or the partition ends, so a walk reads each item once instead of
	 * the whole partition per page. `undefined` when `query` needs the whole
	 * partition: another order, an `offset`, no `limit`, or a `where` on `id`
	 * or a unique key (read by key instead).
	 */
	async function pageInIdOrder(
		context: RepositoryContext,
		query: LookupQuery,
	): Promise<RepositoryData[] | undefined> {
		const { limit, after } = query;
		if (limit === undefined || (query.offset ?? 0) !== 0) return undefined;
		if (!inIdOrder(query)) return undefined;
		// A GSI serves it: it reads the partition of the index instead.
		if (servedBy(context, query) !== undefined) return undefined;
		const where = query.where ?? {};
		if (where.id !== undefined) return undefined;
		if (markedKeyOf(context, where) !== undefined) return undefined;
		const from = after?.[0];
		if (
			after !== undefined &&
			(typeof from !== "string" || byteLength(from) > MAX_SORT_KEY_BYTES)
		)
			return undefined;
		const rows: RepositoryData[] = [];
		if (limit <= 0) return rows;
		const matches = matcherOf(context, query);
		let size = limit;
		let read = 0;
		let ExclusiveStartKey: Record<string, unknown> | undefined;
		do {
			const page = await db.send(
				new QueryCommand({
					TableName,
					KeyConditionExpression:
						from === undefined ? "pk = :pk" : "pk = :pk AND sk > :after",
					ExpressionAttributeValues: {
						":pk": entityPk(context.name),
						...(from === undefined ? {} : { ":after": from }),
					},
					ConsistentRead: true,
					Limit: size,
					ExclusiveStartKey,
				}),
			);
			for (const item of page.Items ?? []) {
				const { data } = item as EntityItem;
				if (matches(data)) rows.push(data);
			}
			read += page.Items?.length ?? 0;
			size = nextSize(limit - rows.length, size, read, rows.length);
			ExclusiveStartKey = page.LastEvaluatedKey;
		} while (ExclusiveStartKey && rows.length < limit);
		return rows.slice(0, limit);
	}

	/** A read through the GSI of a declared index: its partition, or none. */
	interface Served {
		readonly index: IndexLayout;
		/** `undefined` when no item can hold the values, or be in the range. */
		readonly pk: string | undefined;
		/** The first and the last sort key a range on the `orderBy` allows. */
		readonly between?: SortKeyRange;
	}

	/**
	 * The declared index that serves `query` (`query.index`), when its GSI
	 * can: no condition on `id` or a marked unique key (read by key, strongly),
	 * and a present value by equality for each key of its `where`; or another
	 * one, ordered by the key `query` asks a range of, when that one cannot.
	 */
	function servedBy(
		context: RepositoryContext,
		query: LookupQuery,
	): Served | undefined {
		if (query.index === undefined) return undefined;
		const where = query.where ?? {};
		if (where.id !== undefined) return undefined;
		if (markedKeyOf(context, where) !== undefined) return undefined;
		const layout = layoutOf(context);
		const named = layout.find((one) => one.name === query.index);
		if (named === undefined) return undefined;
		const served = servedFrom(context, query, named);
		if (served !== undefined || query.ranges.size + query.prefixes.size !== 1)
			return served;
		// An index chosen by its equality alone does not read the range: one
		// ordered by its key does, as one of its folded text reads a start of it.
		for (const index of layout) {
			const { orderBy, startsWith } = index;
			if (
				!(orderBy !== undefined && query.ranges.has(orderBy)) &&
				!(startsWith !== undefined && query.prefixes.has(startsWith))
			)
				continue;
			const other = servedFrom(context, query, index);
			if (other !== undefined) return other;
		}
		return undefined;
	}

	/** The read of `query` through `index`, when its GSI can serve it. */
	function servedFrom(
		context: RepositoryContext,
		query: LookupQuery,
		index: IndexLayout,
	): Served | undefined {
		const where = query.where ?? {};
		const values = index.where.map((key) => where[key]);
		if (!values.every((value) => isPresent(value) && !isMembership(value)))
			return undefined;
		// A range of the key the index is ordered by, or a start of the text it
		// holds, and of no other.
		const { ranges, prefixes } = query;
		const prefix =
			index.startsWith === undefined
				? undefined
				: prefixes.get(index.startsWith);
		if (prefixes.size !== (prefix === undefined ? 0 : 1)) return undefined;
		const range =
			index.orderBy === undefined ? undefined : ranges.get(index.orderBy);
		if (ranges.size !== (range === undefined ? 0 : 1)) return undefined;
		// Its whole partition, for an index of an order alone, is all the rows.
		if (index.where.length === 0 && range === undefined && prefix === undefined)
			return undefined;
		const between =
			prefix === undefined
				? range && sortKeyRangeOf(range)
				: foldedRangeOf(prefix);
		const pk = indexPartitionOf(
			context.name,
			index.name,
			values.map(storable),
			index.hashed,
		);
		return {
			index,
			pk:
				byteLength(pk) > MAX_PARTITION_KEY_BYTES ||
				(between && compareKeys(between.first, between.last) > 0)
					? undefined
					: pk,
			...(between === undefined ? {} : { between }),
		};
	}

	/**
	 * `query` to look its rows up, or `undefined` when no row meets it. A
	 * range is served by the sort key of an index, or filters the rows an id
	 * or a unique key finds: any other would read the whole partition, so it is
	 * refused before anything is read.
	 */
	function lookupOf(
		context: RepositoryContext,
		given: ProviderQuery,
	): LookupQuery | undefined {
		const query = presentQuery(context, given);
		if (
			query === undefined ||
			(query.ranges.size === 0 &&
				query.prefixes.size === 0 &&
				query.filters.length === 0)
		)
			return query;
		const where = query.where ?? {};
		if (
			where.id !== undefined ||
			markedKeyOf(context, where) !== undefined ||
			servedBy(context, query) !== undefined
		)
			return query;
		if (query.prefixes.size > 0) {
			throw new InvalidRepositoryQuery({
				source: context.name,
				details: {
					reason: `DynamoDB serves "startsWith" (${[...query.prefixes.keys()].map((key) => `"${key}"`).join(", ")}) beside "id" or a unique key, or on the startsWith of a declared index, with every key of its where given by equality and no range or start of another key.`,
				},
			});
		}
		if (query.ranges.size === 0) {
			throw new InvalidRepositoryQuery({
				source: context.name,
				details: {
					reason: `DynamoDB serves ${query.filters.map((name) => `"${name}"`).join(" and ")} beside "id", a unique key or a declared index that serves the other conditions, whose rows it filters. The branches of an "or" are not read one by one: make one query for each.`,
				},
			});
		}
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: {
				reason: `DynamoDB serves a range (${[...query.ranges.keys()].map((key) => `"${key}"`).join(", ")}) beside "id" or a unique key, or on the orderBy of the declared index that serves the query, with every key of its where given by equality.`,
			},
		});
	}

	/** One page of the GSI of `served`, from `start`, at most `limit` items. */
	function queryIndex(
		served: Served,
		forward: boolean,
		limit: number | undefined,
		start: Record<string, unknown> | undefined,
	) {
		const { pk: attribute, sk } = gsiAttributes(served.index.gsi);
		const { between } = served;
		return db.send(
			new QueryCommand({
				TableName,
				IndexName: served.index.gsi,
				KeyConditionExpression:
					between === undefined
						? "#pk = :pk"
						: "#pk = :pk AND #sk BETWEEN :first AND :last",
				ExpressionAttributeNames: {
					"#pk": attribute,
					...(between === undefined ? {} : { "#sk": sk }),
				},
				ExpressionAttributeValues: {
					":pk": served.pk,
					...(between === undefined
						? {}
						: { ":first": between.first, ":last": between.last }),
				},
				ScanIndexForward: forward,
				...(limit === undefined ? {} : { Limit: limit }),
				...(start === undefined ? {} : { ExclusiveStartKey: start }),
			}),
		);
	}

	const forwardOf = (query: ProviderQuery): boolean =>
		query.orderBy?.[0]?.direction !== "desc";

	/** Every item of the partition of `served` in its GSI; the caller filters them. */
	async function indexRows(
		served: Served,
		query: LookupQuery,
	): Promise<RepositoryData[]> {
		const rows: RepositoryData[] = [];
		if (served.pk === undefined) return rows;
		let start: Record<string, unknown> | undefined;
		do {
			const page = await queryIndex(served, forwardOf(query), undefined, start);
			for (const item of page.Items ?? []) rows.push((item as EntityItem).data);
			start = page.LastEvaluatedKey;
		} while (start);
		// In id order, as the partition gives them: ties keep it.
		return rows.sort((a, b) =>
			String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0,
		);
	}

	/**
	 * The `ExclusiveStartKey` of `query.after` in the GSI of `served`, `null`
	 * when the query starts at the beginning, or `undefined` when the order of
	 * the GSI (the `orderBy` of the index, then the id, both one way) is not
	 * exactly the order of `query`, ties included, or `after` holds no id.
	 * Outside the range of `served`, it is `null` before its rows and
	 * `"nothing"` past them.
	 */
	function startOf(
		context: RepositoryContext,
		served: Served,
		query: LookupQuery,
	): Record<string, unknown> | "nothing" | null | undefined {
		// It is in the order of the folded text, which no query asks for.
		if (served.index.startsWith !== undefined) return undefined;
		const orders = query.orderBy ?? [];
		const { orderBy } = served.index;
		const [first, second] = orders;
		let idAt: number;
		if (orderBy === undefined) {
			// The GSI is in id order, as the partition.
			if (first !== undefined && first.key !== "id") return undefined;
			idAt = 0;
		} else {
			if (first?.key !== orderBy) return undefined;
			const direction = first.direction ?? "asc";
			if (second === undefined) {
				// Ties keep the id order of the partition: ascending.
				if (direction !== "asc") return undefined;
				idAt = -1;
			} else {
				if (second.key !== "id" || (second.direction ?? "asc") !== direction)
					return undefined;
				idAt = 1;
			}
		}
		const { after } = query;
		if (after === undefined) return null;
		const id = after[idAt];
		if (
			idAt < 0 ||
			typeof id !== "string" ||
			byteLength(id) > MAX_SORT_KEY_BYTES
		)
			return undefined;
		const { pk, sk } = gsiAttributes(served.index.gsi);
		const order =
			orderBy === undefined ? undefined : storable(after[0] ?? null);
		const from = indexSortKeyOf(order, id);
		if (served.between !== undefined) {
			// DynamoDB refuses a start outside the range of the query.
			const { first: low, last: high } = served.between;
			const side =
				compareKeys(from, low) < 0 ? -1 : compareKeys(from, high) > 0 ? 1 : 0;
			if (side !== 0) return side < 0 === forwardOf(query) ? null : "nothing";
		}
		return {
			...entityKey(context, id),
			[pk]: served.pk,
			[sk]: from,
		};
	}

	/**
	 * A page of `query` read in the order of the GSI of its index: `Query`
	 * with `Limit` from `after` (`ExclusiveStartKey`), filtered in memory and
	 * continued until `offset + limit` rows match or the partition ends, so a
	 * cursor reads each item once and gets full pages. `undefined` when the
	 * order of the GSI is not that of `query`, or without a `limit`.
	 */
	async function pageInIndexOrder(
		context: RepositoryContext,
		query: LookupQuery,
	): Promise<RepositoryData[] | undefined> {
		const served = servedBy(context, query);
		if (served === undefined || query.limit === undefined) return undefined;
		const start = startOf(context, served, query);
		if (start === undefined) return undefined;
		const offset = query.offset ?? 0;
		const need = offset + query.limit;
		const rows: RepositoryData[] = [];
		if (query.limit <= 0 || served.pk === undefined || start === "nothing")
			return rows;
		const matches = matcherOf(context, query);
		let next: Record<string, unknown> | undefined = start ?? undefined;
		let size = need;
		let read = 0;
		do {
			const page = await queryIndex(served, forwardOf(query), size, next);
			for (const item of page.Items ?? []) {
				const { data } = item as EntityItem;
				if (matches(data)) rows.push(data);
			}
			read += page.Items?.length ?? 0;
			size = nextSize(need - rows.length, size, read, rows.length);
			next = page.LastEvaluatedKey;
		} while (next && rows.length < need);
		return rows.slice(offset, need);
	}

	/**
	 * Rows that may match `query`, read the cheapest way: by id, through the
	 * markers of a unique key, through the GSI of a declared index (unless
	 * `byIndex` is false: legacy items have no GSI keys), or the whole
	 * partition. The caller filters them.
	 */
	async function candidates(
		context: RepositoryContext,
		query: LookupQuery,
		byIndex = true,
	): Promise<RepositoryData[]> {
		const where = query.where ?? {};
		if (where.id !== undefined) return getMany(context, valuesOf(where.id));
		// `presentQuery` left no missing value, which no marker would find.
		const key = markedKeyOf(context, where);
		if (key !== undefined) {
			if (isTenantKey(context, key)) await assertMoved(context);
			return getMany(context, await markedIds(context, key, where));
		}
		const served = byIndex ? servedBy(context, query) : undefined;
		if (served !== undefined) {
			if (query.prefixes.size > 0) await assertFilled(context, served.index);
			return indexRows(served, query);
		}
		return partition(context);
	}

	// ── writes ──────────────────────────────────────────────────────────────

	/** Sends one item as its own request, which a transaction of one would only slow down. */
	async function sendOne(item: TransactItem): Promise<void> {
		if (item.Put) await db.send(new PutCommand(item.Put));
		else if (item.Delete) await db.send(new DeleteCommand(item.Delete));
		else if (item.Update) await db.send(new UpdateCommand(item.Update));
		else invalid("Unexpected write.");
	}

	/**
	 * Writes `items` at once, retrying while other transactions conflict. Gives
	 * the index of the item whose condition failed, or `undefined` once written.
	 */
	async function write(
		context: RepositoryContext,
		items: readonly TransactItem[],
	): Promise<number | undefined> {
		if (items.length > TRANSACTION_LIMIT) {
			throw new DynamoDbLimitExceeded({
				source: context.name,
				details: {
					reason: `A write of "${context.name}" needs ${items.length} items (the entity and the markers of its unique keys), more than the ${TRANSACTION_LIMIT} of a DynamoDB transaction.`,
				},
			});
		}
		for (let attempt = 1; attempt <= attempts; attempt++) {
			try {
				if (items.length === 1) await sendOne(items[0] as TransactItem);
				else
					await db.send(
						new TransactWriteCommand({ TransactItems: [...items] }),
					);
				return undefined;
			} catch (error) {
				const failure = writeFailureOf(error);
				if (failure === undefined) throw error;
				if (failure.kind === "condition") return failure.index;
				logger?.debug("dynamodb.retry", {
					operation: "TransactWriteItems",
					repository: context.name,
					attempt,
				});
				await sleep(backoffOf(attempt, baseDelayMs));
			}
		}
		return exhausted(context, "TransactWriteItems");
	}

	const putEntity = (
		context: RepositoryContext,
		data: Record<string, unknown>,
		condition: Condition,
	): TransactItem => ({
		Put: {
			TableName,
			Item: {
				...entityKey(context, idOf(context, data)),
				data,
				m: markersIn(context, data),
				...indexAttributesOf(context, data),
			},
			...condition,
		},
	});

	const putMarker = (
		context: RepositoryContext,
		key: ItemKey,
		id: string,
	): TransactItem => ({
		Put: {
			TableName,
			Item: { ...markerKey(context, key), id },
			// Its own marker, left by a write that did not know of it, is kept.
			ConditionExpression: "attribute_not_exists(pk) OR #id = :id",
			ExpressionAttributeNames: { "#id": "id" },
			ExpressionAttributeValues: { ":id": id },
		},
	});

	const deleteMarker = (
		context: RepositoryContext,
		key: ItemKey,
	): TransactItem => ({
		Delete: { TableName, Key: markerKey(context, key) },
	});

	/** A check, in a transaction, that no item is at `key`. */
	const absent = (key: ItemKey): TransactItem => ({
		ConditionCheck: { TableName, Key: key, ...NEW_ITEM },
	});

	/**
	 * Deletes the marker at `key`, unless another entity than `id` holds it
	 * (in the legacy layout, a duplicate the old provider let in).
	 */
	const deleteOwnMarker = (key: ItemKey, id: string): TransactItem => ({
		Delete: {
			TableName,
			Key: key,
			ConditionExpression: "attribute_not_exists(#id) OR #id = :id",
			ExpressionAttributeNames: { "#id": "id" },
			ExpressionAttributeValues: { ":id": id },
		},
	});

	/**
	 * The markers of its tenant `item` still holds though its `m` names none,
	 * as an instance of a version without scopes writes a row back, and those of
	 * keys that are no longer unique (`markersLeft`).
	 */
	async function strayMarkers(
		context: RepositoryContext,
		item: EntityItem,
	): Promise<ItemKey[]> {
		const left = markersLeft(context, item);
		const strays =
			context.scope === undefined || tenantOfMarkers(item.m) !== undefined
				? []
				: [...wantedMarkers(context, item.data)]
						.filter(([key]) => isTenantKey(context, key))
						.map(([, marker]) => marker)
						.filter(
							({ pk, sk }) =>
								byteLength(pk) <= MAX_PARTITION_KEY_BYTES &&
								byteLength(sk) <= MAX_SORT_KEY_BYTES,
						);
		const keys = [...left, ...strays];
		if (keys.length === 0) return [];
		return (await batchGet(context, keys))
			.filter((marker) => marker.id === item.sk)
			.map(({ pk, sk }) => ({ pk, sk }) as ItemKey);
	}

	/**
	 * The items of a write, each with what its failed condition means: the
	 * entity changed (or its id is taken), or a unique key is held.
	 */
	type Step = readonly [TransactItem, "entity" | { readonly key: string }];

	/**
	 * Writes `steps` at once. Gives `true` once written, `false` when the
	 * condition of the entity failed, and throws `RepositoryUniqueViolation`
	 * when a unique value is held.
	 */
	async function writeSteps(
		context: RepositoryContext,
		steps: readonly Step[],
	): Promise<boolean> {
		const failed = await write(
			context,
			steps.map(([item]) => item),
		);
		if (failed === undefined) return true;
		const blame = steps[failed]?.[1] ?? "entity";
		if (blame === "entity") return false;
		throw uniqueViolation(context, blame.key);
	}

	/**
	 * Inserts `data` with its markers. Gives `false` when an item already holds
	 * its id (in either layout), and throws `RepositoryUniqueViolation` for
	 * another unique key (its current or legacy marker).
	 */
	async function create(
		context: RepositoryContext,
		data: Record<string, unknown>,
	): Promise<boolean> {
		const id = idOf(context, data);
		const steps: Step[] = [[putEntity(context, data, NEW_ITEM), "entity"]];
		const old = legacyEntityKey(context, id);
		if (old !== undefined) steps.push([absent(old), "entity"]);
		for (const [key, marker] of wantedMarkers(context, data)) {
			steps.push([putMarker(context, marker, id), { key }]);
			const oldMarker = legacyMarkerKey(context, key, data[key]);
			if (oldMarker !== undefined) steps.push([absent(oldMarker), { key }]);
		}
		return writeSteps(context, steps);
	}

	// ── sequences ───────────────────────────────────────────────────────────

	/** The sequences whose counters were started, or are being so. */
	const started = new Map<string, Promise<void>>();

	/** The key of a counter, checked to be one DynamoDB takes. */
	const counterAt = (
		context: RepositoryContext,
		counter: Parameters<typeof counterKey>[1],
	): ItemKey => {
		const key = counterKey(context.name, counter);
		if (byteLength(key.pk) > MAX_PARTITION_KEY_BYTES) {
			throw new DynamoDbLimitExceeded({
				source: context.name,
				details: {
					reason: `The values a sequence of "${context.name}" is counted by make a partition key of more than ${MAX_PARTITION_KEY_BYTES} bytes, the most DynamoDB holds.`,
				},
			});
		}
		return key;
	};

	/**
	 * Starts the counters of the sequence `key` after the highest number
	 * stored in each, once for the table: the rows of the repository are read
	 * whole, then an item says so. A counter that is there is kept, as another
	 * process may be using it.
	 */
	function startCounters(
		context: RepositoryContext,
		key: string,
	): Promise<void> {
		const { where } = sequenceCounterOf(context, key, {});
		const mark = counterAt(context, [key, Object.keys(where)]);
		const known = started.get(mark.pk);
		if (known !== undefined) return known;
		const starting = (async () => {
			const found = await db.send(
				new GetCommand({ TableName, Key: mark, ConsistentRead: true }),
			);
			if (found.Item !== undefined) return;
			const highest = new Map<string, number>();
			const older = context.sequences?.[key]?.renamedFrom?.[key] ?? key;
			for (const row of await partition(context)) {
				const number = sequenceNumberOf(row[key] ?? row[older]);
				if (number === undefined) continue;
				const { id } = sequenceCounterOf(context, key, row);
				highest.set(id, Math.max(highest.get(id) ?? 0, number));
			}
			for (const [id, n] of highest) {
				await write(context, [
					{
						Put: {
							TableName,
							Item: { ...counterAt(context, id), n },
							...NEW_ITEM,
						},
					},
				]);
			}
			await write(context, [{ Put: { TableName, Item: { ...mark } } }]);
		})();
		started.set(mark.pk, starting);
		starting.catch(() => started.delete(mark.pk));
		return starting;
	}

	/** Adds 1 to the counter at `Key`; `undefined` when it must be there and is not. */
	async function nextOf(
		context: RepositoryContext,
		Key: ItemKey,
		present: boolean,
	): Promise<number | undefined> {
		for (let attempt = 1; attempt <= attempts; attempt++) {
			try {
				const { Attributes } = await db.send(
					new UpdateCommand({
						TableName,
						Key,
						UpdateExpression: "SET #n = if_not_exists(#n, :zero) + :one",
						...(present ? { ConditionExpression: "attribute_exists(pk)" } : {}),
						ExpressionAttributeNames: { "#n": "n" },
						ExpressionAttributeValues: { ":zero": 0, ":one": 1 },
						ReturnValues: "UPDATED_NEW",
					}),
				);
				return sequenceNumberOf(Attributes?.n);
			} catch (error) {
				const failure = writeFailureOf(error);
				if (failure === undefined) throw error;
				if (failure.kind === "condition") return undefined;
				await sleep(backoffOf(attempt, baseDelayMs));
			}
		}
		return exhausted(context, "UpdateItem");
	}

	/**
	 * The numbers of the sequences of `data`, about to be inserted: the next
	 * of each counter, or the one it comes with (`app.migrate` moves a row),
	 * which the next ones are then higher than. They are taken before the
	 * entity is written, so an insert that fails leaves a gap.
	 */
	async function numbersOf(
		context: RepositoryContext,
		data: RepositoryData,
	): Promise<Record<string, number>> {
		const numbers: Record<string, number> = {};
		for (const key of Object.keys(context.sequences ?? {})) {
			const Key = counterAt(context, sequenceCounterOf(context, key, data).id);
			const given = sequenceNumberOf(data[key]);
			if (given !== undefined) {
				await startCounters(context, key);
				// A failed condition: the counter is past it already.
				await write(context, [
					{
						Put: {
							TableName,
							Item: { ...Key, n: given },
							ConditionExpression: "attribute_not_exists(pk) OR #n < :n",
							ExpressionAttributeNames: { "#n": "n" },
							ExpressionAttributeValues: { ":n": given },
						},
					},
				]);
				numbers[key] = given;
				continue;
			}
			let next = await nextOf(context, Key, true);
			if (next === undefined) {
				await startCounters(context, key);
				next = await nextOf(context, Key, false);
			}
			numbers[key] = next as number;
		}
		return numbers;
	}

	/**
	 * Replaces `previous` by `data`, moving the markers of the unique values
	 * that changed (or whose tenant did, or that were written before the
	 * repository was scoped). Gives `false` when the item changed since it was read (or
	 * a value of `equal` differs), and throws `RepositoryUniqueViolation` when
	 * another entity holds a new unique value.
	 */
	async function replace(
		context: RepositoryContext,
		previous: EntityItem,
		data: Record<string, unknown>,
		equal?: readonly Equal[],
	): Promise<boolean> {
		const id = idOf(context, data);
		if (isLegacy(context, previous))
			return move(context, previous, data, equal);
		const held = heldMarkers(context, previous);
		const wanted = wantedMarkers(context, data);
		const removed = [...held].filter(
			([key, marker]) => !sameKey(marker, wanted.get(key)),
		);
		const added = [...wanted].filter(
			([key, marker]) => !sameKey(marker, held.get(key)),
		);
		const strays = (await strayMarkers(context, previous)).filter(
			(stray) => ![...wanted.values()].some((marker) => sameKey(stray, marker)),
		);
		const steps: Step[] = [
			[putEntity(context, data, unchanged(previous.m, equal)), "entity"],
			...strays.map((key): Step => [deleteOwnMarker(key, id), "entity"]),
			...removed.map(
				([, marker]): Step => [deleteMarker(context, marker), "entity"],
			),
		];
		for (const [key, marker] of added) {
			steps.push([putMarker(context, marker, id), { key }]);
			const oldMarker = legacyMarkerKey(context, key, data[key]);
			if (oldMarker !== undefined) steps.push([absent(oldMarker), { key }]);
		}
		return writeSteps(context, steps);
	}

	/**
	 * Replaces the legacy entity `previous` by `data` at the current keys, in
	 * one transaction: the current entity and its markers are written, the
	 * legacy entity and its markers deleted. Gives `false` when the legacy
	 * entity changed or moved since it was read.
	 */
	async function move(
		context: RepositoryContext,
		previous: EntityItem,
		data: Record<string, unknown>,
		equal: readonly Equal[] = [],
	): Promise<boolean> {
		const id = idOf(context, data);
		const before = previous.data;
		const keys = markedKeys(context);
		// The unique values it was read with, which its legacy markers hold.
		const held = keys
			.filter((key) =>
				["string", "number", "boolean"].includes(typeof before[key]),
			)
			.map((key) => [key, before[key]] as const);
		const steps: Step[] = [
			[putEntity(context, data, NEW_ITEM), "entity"],
			[
				{
					Delete: {
						TableName,
						Key: { pk: previous.pk, sk: previous.sk },
						...unchanged(previous.m, [...equal, ...held]),
					},
				},
				"entity",
			],
		];
		const deleted = new Set<string>();
		for (const key of keys) {
			if (!isPresent(before[key])) continue;
			const oldMarker = legacyMarkerKey(context, key, before[key]);
			if (oldMarker === undefined) continue;
			const at = `${oldMarker.pk}\u0000${oldMarker.sk}`;
			if (deleted.has(at)) continue;
			deleted.add(at);
			steps.push([deleteOwnMarker(oldMarker, id), { key }]);
		}
		for (const [key, marker] of wantedMarkers(context, data)) {
			steps.push([putMarker(context, marker, id), { key }]);
			const oldMarker = legacyMarkerKey(context, key, data[key]);
			// A value it held: its legacy marker is deleted above.
			if (
				oldMarker !== undefined &&
				!deleted.has(`${oldMarker.pk}\u0000${oldMarker.sk}`)
			)
				steps.push([absent(oldMarker), { key }]);
		}
		return writeSteps(context, steps);
	}

	/**
	 * Deletes the markers of the partition `pk` that no entity holds, each in
	 * a transaction with `unheld(id)`, the check that its entity does not. A
	 * failed condition leaves the marker: its entity holds it, or the marker
	 * changed meanwhile.
	 */
	async function dropMarkers(
		context: RepositoryContext,
		pk: string,
		unheld: (id: string) => TransactItem,
	): Promise<void> {
		for await (const marker of itemsOf(pk)) {
			const id = (marker as { readonly id?: unknown }).id;
			const owner =
				typeof id === "string" &&
				id.length > 0 &&
				byteLength(id) <= MAX_SORT_KEY_BYTES
					? id
					: undefined;
			await write(context, [
				...(owner === undefined ? [] : [unheld(owner)]),
				{
					Delete: {
						TableName,
						Key: { pk: marker.pk, sk: marker.sk },
						...(owner === undefined
							? {}
							: {
									ConditionExpression: "#id = :id",
									ExpressionAttributeNames: { "#id": "id" },
									ExpressionAttributeValues: { ":id": owner },
								}),
					},
				},
			]);
		}
	}

	/** The error of `item`, whose value of `key` another row of its tenant holds. */
	async function duplicateOf(
		context: RepositoryContext,
		item: EntityItem,
		key: string,
	): Promise<DuplicateError | undefined> {
		const marker = wantedMarkers(context, item.data).get(key);
		if (marker === undefined) return undefined;
		const [holder] = await batchGet(context, [marker]);
		return typeof holder?.id !== "string"
			? undefined
			: new DynamoDbDuplicateInTenant({
					source: context.name,
					details: { key, ids: [item.sk, holder.id] },
				});
	}

	/**
	 * Moves the markers of each row of `context` that are not those of its
	 * tenant (`isUnmoved`), then deletes the markers without a tenant that no
	 * row holds, which would stop the calls of the repository (`assertMoved`).
	 */
	async function moveMarkers(context: RepositoryContext): Promise<void> {
		let moved = 0;
		for await (const item of itemsOf(entityPk(context.name))) {
			let previous: EntityItem | undefined = item;
			for (let attempt = 1; ; attempt++) {
				if (previous === undefined || !isUnmoved(context, previous)) break;
				try {
					if (await replace(context, previous, previous.data)) {
						moved += 1;
						break;
					}
				} catch (error) {
					if (!(error instanceof RepositoryUniqueViolation)) throw error;
					const { key } = error.details as { readonly key: string };
					throw (await duplicateOf(context, previous, key)) ?? error;
				}
				if (attempt >= attempts) exhausted(context, "migrate");
				previous = await getItem(context, previous.sk);
			}
		}
		for (const key of markedKeys(context)) {
			if (!isTenantKey(context, key)) continue;
			await dropMarkers(context, uniquePk(context.name, key), (id) => ({
				ConditionCheck: {
					TableName,
					Key: entityKey(context, id),
					ConditionExpression:
						"attribute_not_exists(pk) OR begins_with(#m, :scoped)",
					ExpressionAttributeNames: { "#m": "m" },
					ExpressionAttributeValues: { ":scoped": SCOPED_MARKERS },
				},
			}));
		}
		if (moved > 0)
			logger?.debug("dynamodb.scope", { repository: context.name, moved });
	}

	/**
	 * Moves the entities of `context` still in the legacy layout to the
	 * current keys, then deletes the legacy markers whose entity is gone from
	 * the legacy layout (moved or removed, or left by a race of the old
	 * provider), which would otherwise hold their values.
	 */
	async function moveLegacy(context: RepositoryContext): Promise<void> {
		const pk = legacyPk(context);
		if (pk === undefined) return;
		let moved = 0;
		for await (const item of itemsOf(pk)) {
			let previous: EntityItem | undefined = item;
			for (let attempt = 1; ; attempt++) {
				if (previous === undefined || !isLegacy(context, previous)) break;
				if (await replace(context, previous, previous.data)) {
					moved += 1;
					break;
				}
				if (attempt >= attempts) exhausted(context, "migrate");
				previous = await getItem(context, previous.sk);
			}
		}
		for (const key of markedKeys(context))
			await dropMarkers(context, legacyMarkerPk(context, key), (id) =>
				absent({ pk, sk: id }),
			);
		if (moved > 0)
			logger?.debug("dynamodb.legacy", { repository: context.name, moved });
	}

	/** Whether `data` expired at `now` by the expiry key of `context`. */
	const isExpired = (
		context: RepositoryContext,
		data: RepositoryData,
		now: string | undefined,
	): boolean => {
		const expiry = expiryKeyOf(context);
		return (
			expiry !== undefined &&
			!matchesQuery(data, { withDeleted: true, now }, expiry)
		);
	};

	/** Logs an error that is not afora's own, then rethrows it. */
	const logged =
		<Args extends unknown[], Result>(
			operation: string,
			run: (context: RepositoryContext, ...args: Args) => Promise<Result>,
		) =>
		async (context: RepositoryContext, ...args: Args): Promise<Result> => {
			try {
				return await run(context, ...args);
			} catch (error) {
				if (!(error instanceof Exception)) {
					logger?.warn("dynamodb.error", {
						operation,
						repository: context.name,
						error: error instanceof Error ? error.name : String(error),
						message: error instanceof Error ? error.message : undefined,
					});
				}
				throw error;
			}
		};

	const patch = patchOver<EntityItem>({
		db,
		TableName,
		attempts,
		baseDelayMs,
		sleep,
		keyOf: entityKey,
		assertMoved,
		assertIndexable(context, set, id) {
			for (const index of layoutOf(context)) {
				const sorted = index.startsWith ?? index.orderBy;
				if (sorted !== undefined && isPresent(valueAt(set, sorted)))
					indexSk(context, index, set, id);
				const values = index.where.map((key) => valueAt(set, key));
				if (values.every(isPresent)) indexPk(context, index, values);
			}
		},
		getItem,
		async moved(context, stored) {
			const { scope } = context;
			if (scope?.value !== undefined && stored.data[scope.key] !== scope.value)
				return false;
			if (
				isPresent(stored.data.deletedAt) ||
				isExpired(context, stored.data, undefined)
			)
				return false;
			assertMarkers(context, stored);
			if (!isLegacy(context, stored)) return false;
			await replace(context, stored, stored.data, tenantEqual(context));
			return true;
		},
		syncIndexes: (context, id, applied) =>
			syncIndexesAfter("patch", context, id, applied),
		exhausted,
	});

	return {
		capabilities: Object.freeze({
			keyset: true,
			versioning: true,
			atomic: true,
			patch: true,
			expiry: true,
			scopes: true,
			sequences: true,
			localized: true,
			indexes: gsis !== false,
			operators: OPERATORS,
			indexedOperators: true,
			[EXPECTED_ROW]: true,
		}),

		// What a readiness check asks: a read of a key no item has, which needs
		// no permission the provider does not use already.
		async ping() {
			await db.send(
				new GetCommand({
					TableName,
					Key: { pk: "afora#ping", sk: "afora#ping" },
				}),
			);
		},

		findOne: logged("findOne", async (context, given: ProviderQuery = {}) => {
			const query = lookupOf(context, given);
			if (query === undefined) return undefined;
			const one = { ...query, limit: Math.min(query.limit ?? 1, 1) };
			const current = !(await legacyHolds(context));
			const [first] =
				(current ? await pageInIndexOrder(context, one) : undefined) ??
				selected(context, await candidates(context, one, current), one);
			return first;
		}),

		findMany: logged("findMany", async (context, given: ProviderQuery = {}) => {
			const query = lookupOf(context, given);
			if (query === undefined) return [];
			// While legacy entities are left, pages read both partitions whole.
			if (await legacyHolds(context))
				return selected(
					context,
					await candidates(context, query, false),
					query,
				);
			return (
				(await pageInIndexOrder(context, query)) ??
				(await pageInIdOrder(context, query)) ??
				selected(context, await candidates(context, query), query)
			);
		}),

		count: logged("count", async (context, given: ProviderQuery = {}) => {
			const query = lookupOf(context, given);
			if (query === undefined) return 0;
			const byIndex = !(await legacyHolds(context));
			return (await candidates(context, query, byIndex)).filter(
				matcherOf(context, query),
			).length;
		}),

		insert: logged("insert", async (context, data: RepositoryData) => {
			const value = storable(data) as Record<string, unknown>;
			await assertMoved(context);
			const sequences =
				context.sequences === undefined
					? undefined
					: await numbersOf(context, data);
			if (sequences !== undefined) Object.assign(value, sequences);
			if (!(await create(context, value))) throw uniqueViolation(context, "id");
			return sequences && { id: value.id as string, sequences };
		}),

		update: logged(
			"update",
			async (
				context,
				data: RepositoryData,
				options: {
					readonly expectedVersion?: number;
					readonly [EXPECTED_ROW]?: RepositoryData;
				} = {},
			) => {
				const value = storable(data) as Record<string, unknown>;
				const id = idOf(context, value);
				const { expectedVersion: expected, [EXPECTED_ROW]: row } = options;
				await assertMoved(context);
				const conflict = () =>
					new RepositoryConcurrencyConflict({
						source: context.name,
						details: {
							id,
							expected: typeof row?.version === "number" ? row.version : 1,
						},
					});
				// `row`, then what is stored for it: the condition of a first write
				// that failed may be right but for the digits JavaScript leaves out.
				let held: unknown = row;
				const passes = row === undefined ? attempts : Math.max(2, attempts);
				for (let attempt = 1; attempt <= passes; attempt++) {
					const previous = await getItem(context, id);
					if (!previous) throw notFound(context, id);
					assertTenant(context, previous.data);
					assertMarkers(context, previous);
					if (row !== undefined && attempt > 1) {
						held = await exactly(previous, row);
						if (held === undefined) throw conflict();
					}
					const actual = previous.data.version;
					// An item stored before the entity was versioned holds no
					// version: it reads back as version 1, so 1 matches it.
					if (
						expected !== undefined &&
						actual !== expected &&
						!(actual === undefined && expected === 1)
					) {
						throw new RepositoryConcurrencyConflict({
							source: context.name,
							details: {
								id,
								expected,
								...(typeof actual === "number" ? { actual } : {}),
							},
						});
					}
					const equal: readonly Equal[] = [
						...tenantEqual(context),
						...(expected === undefined
							? []
							: [["version", expected, expected === 1] as const]),
						...(row === undefined ? [] : [[undefined, held] as const]),
					];
					if (await replace(context, previous, value, equal)) return;
				}
				// The caller reads the row again, however few the attempts.
				if (row !== undefined) throw conflict();
				exhausted(context, "update");
			},
		),

		remove: logged(
			"remove",
			async (
				context,
				id: string,
				options: { readonly expectedVersion?: number } = {},
			) => {
				const expected = options.expectedVersion;
				await assertMoved(context);
				// Markers another entity holds: left to it.
				const others = new Set<string>();
				for (let attempt = 1; attempt <= attempts; attempt++) {
					const previous =
						typeof id === "string" && id.length > 0
							? await getItem(context, id)
							: undefined;
					if (!previous) throw notFound(context, id);
					assertTenant(context, previous.data);
					assertMarkers(context, previous);
					const actual = previous.data.version;
					// An item stored before the entity was versioned holds no
					// version: it reads back as version 1, so 1 matches it.
					if (
						expected !== undefined &&
						actual !== expected &&
						!(actual === undefined && expected === 1)
					) {
						throw new RepositoryConcurrencyConflict({
							source: context.name,
							details: {
								id,
								expected,
								...(typeof actual === "number" ? { actual } : {}),
							},
						});
					}
					const old = isLegacy(context, previous);
					const held = [...heldMarkers(context, previous)];
					const markers = held.flatMap(([key, current]): TransactItem[] => {
						if (!old) return [deleteMarker(context, current)];
						const at = legacyMarkerKey(context, key, previous.data[key]);
						return at === undefined || others.has(`${at.pk}\u0000${at.sk}`)
							? []
							: [deleteOwnMarker(at, id)];
					});
					if (!old)
						for (const stray of await strayMarkers(context, previous))
							markers.push(deleteOwnMarker(stray, id));
					const failed = await write(context, [
						{
							Delete: {
								TableName,
								Key: { pk: previous.pk, sk: previous.sk },
								...unchanged(previous.m, [
									...tenantEqual(context),
									...(expected === undefined
										? []
										: [["version", expected, expected === 1] as const]),
								]),
							},
						},
						...markers,
					]);
					if (failed === undefined) return;
					const marker = markers[failed - 1]?.Delete?.Key;
					if (marker) others.add(`${marker.pk}\u0000${marker.sk}`);
				}
				exhausted(context, "remove");
			},
		),

		increment: logged(
			"increment",
			async (
				context,
				id: string,
				deltas: Readonly<Record<string, number>>,
				options: {
					readonly set?: RepositoryData;
					readonly create?: RepositoryData;
					readonly now?: string;
				} = {},
			) => {
				const marked = markedKeys(context);
				const set = storable(options.set ?? {}) as Record<string, unknown>;
				// The tenant is in the markers, which an increment leaves as they are.
				const fixed = ["id", ...marked, context.scope?.key];
				for (const key of [...Object.keys(deltas), ...Object.keys(set)]) {
					if (fixed.includes(key)) {
						throw new InvalidRepositoryQuery({
							source: context.name,
							details: {
								reason:
									key === context.scope?.key
										? `increment cannot change the key of the scope, "${key}".`
										: `increment cannot change the unique key "${key}" on DynamoDB.`,
							},
						});
					}
				}
				const names: Record<string, string> = {
					"#data": "data",
					"#deletedAt": "deletedAt",
				};
				const values: Record<string, unknown> = { ":null": "NULL" };
				const assignments: string[] = [];
				Object.entries(deltas).forEach(([key, delta], index) => {
					names[`#d${index}`] = key;
					values[`:d${index}`] = delta;
					values[":zero"] = 0;
					assignments.push(
						`#data.#d${index} = if_not_exists(#data.#d${index}, :zero) + :d${index}`,
					);
				});
				Object.entries(set).forEach(([key, value], index) => {
					if (Object.hasOwn(deltas, key)) return;
					names[`#s${index}`] = key;
					values[`:s${index}`] = value;
					assignments.push(`#data.#s${index} = :s${index}`);
				});
				const conditions = [
					"attribute_exists(pk)",
					"(attribute_not_exists(#data.#deletedAt) OR attribute_type(#data.#deletedAt, :null))",
				];
				for (const [key, value] of tenantEqual(context)) {
					names["#tenant"] = key;
					values[":tenant"] = value;
					conditions.push("#data.#tenant = :tenant");
				}
				if (context.scope === undefined) {
					// Not the row of a scoped repository: see assertMarkers.
					names["#m"] = "m";
					values[":scoped"] = SCOPED_MARKERS;
					conditions.push(
						"(attribute_not_exists(#m) OR NOT begins_with(#m, :scoped))",
					);
				}
				const expiry = expiryKeyOf(context);
				if (expiry !== undefined) {
					// ISO 8601 dates of one format compare as strings.
					names["#expiry"] = expiry;
					values[":now"] = options.now ?? new Date().toISOString();
					conditions.push(
						"(attribute_not_exists(#data.#expiry) OR attribute_type(#data.#expiry, :null) OR #data.#expiry > :now)",
					);
				}
				await assertMoved(context);
				for (let attempt = 1; attempt <= attempts; attempt++) {
					if (assignments.length > 0) {
						try {
							const { Attributes } = await db.send(
								new UpdateCommand({
									TableName,
									Key: entityKey(context, id),
									UpdateExpression: `SET ${assignments.join(", ")}`,
									ConditionExpression: conditions.join(" AND "),
									ExpressionAttributeNames: names,
									ExpressionAttributeValues: values,
									ReturnValues: "ALL_NEW",
								}),
							);
							const applied = Attributes as EntityItem;
							// Applied: nothing below may run this increment again.
							await syncIndexesAfter("increment", context, id, applied);
							return applied.data;
						} catch (error) {
							const failure = writeFailureOf(error);
							if (failure === undefined) throw error;
							if (failure.kind === "conflict") {
								await sleep(backoffOf(attempt, baseDelayMs));
								continue;
							}
						}
					}
					const stored = await getItem(context, id);
					if (stored !== undefined) assertTenant(context, stored.data);
					const alive =
						stored !== undefined &&
						!isPresent(stored.data.deletedAt) &&
						!isExpired(context, stored.data, options.now);
					if (alive && assignments.length === 0) return stored.data;
					if (stored !== undefined) assertMarkers(context, stored);
					if (alive && isLegacy(context, stored)) {
						// Moved to its current key, then incremented there.
						await replace(context, stored, stored.data, tenantEqual(context));
						continue;
					}
					if (!options.create) {
						if (alive) continue;
						throw notFound(context, id);
					}
					const created = storable({ ...options.create, id }) as Record<
						string,
						unknown
					>;
					if (!stored) {
						// Lost to a concurrent insert of the id: increment that one.
						if (await create(context, created)) return created;
						continue;
					}
					// A soft-deleted row keeps its id, as an insert finds.
					if (isPresent(stored.data.deletedAt))
						throw uniqueViolation(context, "id");
					if (alive) continue;
					// An expired row is replaced, unless it changed meanwhile.
					const at = (expiry === undefined ? undefined : stored.data[expiry]) as
						| unknown
						| undefined;
					if (
						await replace(context, stored, created, [
							...tenantEqual(context),
							...(expiry === undefined || at === undefined
								? []
								: [[expiry, at] as const]),
						])
					)
						return created;
				}
				return exhausted(context, "increment");
			},
		),

		patch: logged("patch", patch),

		/**
		 * What finds, among some rows, those with a value in clear of a key that
		 * is encrypted by now, in the keys of an index or of a marker, and with
		 * `apply` takes those out of the item, and nothing else. An attribute with
		 * the name of a GSI is afora's when it holds the key of an index of the
		 * entity. `app.migrate` calls it.
		 */
		copiesInClear: async (context: RepositoryContext) => {
			const written = `I#${context.name}#`;
			/** The attributes of the GSIs `item` is no longer in. */
			const indexesLeft = (item: EntityItem): string[] => {
				const expected = indexAttributesOf(context, item.data);
				return (gsis === false ? DEFAULT_GSIS : gsis).flatMap((gsi) => {
					const { pk, sk } = gsiAttributes(gsi);
					const held = item[pk];
					return expected[pk] === undefined &&
						typeof held === "string" &&
						held.startsWith(written)
						? [pk, ...(item[sk] === undefined ? [] : [sk])]
						: [];
				});
			};
			/** Writes `item` without them; `false` when it changed meanwhile. */
			const clear = async (item: EntityItem): Promise<boolean> => {
				const attributes = indexesLeft(item);
				const condition = unchanged(item.m, [[undefined, item.data]]);
				const id = idOf(context, item.data);
				const left = markersLeft(context, item).length > 0;
				return writeSteps(context, [
					[
						{
							Update: {
								TableName,
								Key: entityKey(context, id),
								...condition,
								UpdateExpression: [
									...(left ? ["SET #m = :left"] : []),
									...(attributes.length === 0
										? []
										: [
												`REMOVE ${attributes.map((_, at) => `#gone${at}`).join(", ")}`,
											]),
								].join(" "),
								ExpressionAttributeNames: {
									...condition.ExpressionAttributeNames,
									...Object.fromEntries(
										attributes.map((name, at) => [`#gone${at}`, name]),
									),
								},
								...(left
									? {
											ExpressionAttributeValues: {
												...condition.ExpressionAttributeValues,
												":left": markersIn(context, item.data),
											},
										}
									: {}),
							},
						},
						"entity",
					],
					...(await strayMarkers(context, item)).map(
						(key): Step => [deleteOwnMarker(key, id), "entity"],
					),
				]);
			};
			const holds = (item: EntityItem): boolean =>
				!isLegacy(context, item) &&
				(markersLeft(context, item).length > 0 || indexesLeft(item).length > 0);
			return async (
				rows: readonly { readonly id: string }[],
				{ apply }: { readonly apply: boolean },
			) => {
				const found = (
					await batchGet(
						context,
						rows.map(({ id }) => entityKey(context, id)),
					)
				).filter((item) => holds(item as EntityItem)) as EntityItem[];
				for (const first of apply ? found : []) {
					let item: EntityItem | undefined = first;
					for (let attempt = 1; item !== undefined && holds(item); attempt++) {
						if (attempt > attempts) exhausted(context, "migrate");
						if (await clear(item)) break;
						item = await getItem(context, first.sk);
					}
				}
				return { cleared: found.map(({ sk }) => sk), left: [], notes: [] };
			};
		},

		async migrate(context?: RepositoryContext) {
			// DynamoDB has no schema: items keep every key of their data
			// (`$v` included), old versions are upgraded on read and rewritten
			// by the backfill of `app.migrate`, and the rows of a previous name
			// stay in its own partition (`E#<previous name>Repository`). What
			// it does write are the entities still in a legacy layout, moved
			// to the current keys, and the keys of the GSIs of declared
			// indexes, on the items written before an index was declared; and
			// the markers of a scoped repository, by tenant.
			if (context === undefined) return;
			await moveLegacy(context);
			if (context.scope !== undefined) await moveMarkers(context);
			if (layoutOf(context).length === 0) return;
			for await (const item of itemsOf(entityPk(context.name)))
				await syncIndexes(context, item);
			for (const index of layoutOf(context))
				if (index.startsWith !== undefined)
					await sendOne({
						Put: { TableName, Item: filledItem(context, index) },
					});
		},

		...(legacy === undefined
			? {}
			: {
					legacyRemaining: logged(
						"legacyRemaining",
						async (context: RepositoryContext) => {
							const pk = legacyPk(context);
							if (pk === undefined) return 0;
							let count = 0;
							let ExclusiveStartKey: Record<string, unknown> | undefined;
							do {
								const page = await db.send(
									new QueryCommand({
										TableName,
										KeyConditionExpression: "pk = :pk",
										ExpressionAttributeValues: { ":pk": pk },
										ConsistentRead: true,
										Select: "COUNT",
										ExclusiveStartKey,
									}),
								);
								count += page.Count ?? page.Items?.length ?? 0;
								ExclusiveStartKey = page.LastEvaluatedKey;
							} while (ExclusiveStartKey);
							return count;
						},
					),
				}),
	} as DynamoDbProvider;
}
