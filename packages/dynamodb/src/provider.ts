import {
	Exception,
	type ILogger,
	InvalidRepositoryDeclaration,
	InvalidRepositoryIncrement,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "@afora/core";
import type {
	IncrementBounds,
	IRepositoryProvider,
	ProviderQuery,
	RepositoryContext,
	RepositoryData,
} from "@afora/core/adapters";
import { matchesQuery, selectRows } from "@afora/core/adapters";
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
	entityPk,
	exactNumber,
	indexPartitionOf,
	indexSortKeyOf,
	isPresent,
	legacyUniquePk,
	MAX_PARTITION_KEY_BYTES,
	MAX_SORT_KEY_BYTES,
	markerOf,
	markersOf,
	readNumber,
	sameRead,
	storable,
	uniquePk,
	valueOfAttribute,
} from "./encoding";
import { backoffOf, writeFailureOf } from "./errors";
import { DynamoDbLimitExceeded, DynamoDbRetriesExhausted } from "./exceptions";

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
 * versions, increments atomically and leaves expired records out. It has no
 * transactions: DynamoDB only writes up to 100 items at once, without reads
 * in between.
 */
export type DynamoDbProvider = IRepositoryProvider & {
	readonly capabilities: {
		readonly keyset: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly expiry: true;
		/** `true` unless the option `indexes` is `false`. */
		readonly indexes: boolean;
	};
	/**
	 * DynamoDB has no schema to change: this writes the index attributes of
	 * the items that lack them or hold stale ones (written before an index
	 * was declared), which `app.migrate({ mode: "apply" })` calls before its
	 * backfill (the plan it gives is not needed). With the option `legacy`, it
	 * first moves the entities still in the legacy layout, and deletes the
	 * legacy markers no entity holds any more. See the README.
	 */
	migrate(context?: RepositoryContext, plan?: unknown): Promise<void>;
	/**
	 * With the option `legacy`: how many entities of the repository are
	 * still in the legacy layout. `app.migrate({ mode: "apply" })` moves them;
	 * once every repository gives 0, the option can be removed.
	 */
	legacyRemaining?(context: RepositoryContext): Promise<number>;
};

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
	/** `markersOf(data)`, which writes condition on. */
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

/**
 * `query` without the missing values (`undefined` or `null`) of its `in`
 * lists, or `undefined` when a key of `where` is given one: a missing value
 * matches no row.
 */
function presentQuery(query: ProviderQuery): ProviderQuery | undefined {
	if (query.where === undefined) return query;
	const where: Record<string, unknown> = {};
	for (const [key, condition] of Object.entries(query.where)) {
		if (!isPresent(condition)) return undefined;
		where[key] = isMembership(condition)
			? { in: condition.in.filter(isPresent) }
			: condition;
	}
	return { ...query, where };
}

/** The key holding the expiry of the entities of `context`, on any version of `@afora/core`. */
const expiryKeyOf = (context: RepositoryContext): string | undefined =>
	(context as { readonly expiry?: { readonly key: string } }).expiry?.key;

/** The unique keys enforced with markers: every one but `id`, the sort key. */
const markedKeys = (context: RepositoryContext): readonly string[] =>
	context.unique.filter((key) => key !== "id");

const NEW_ITEM: Condition = { ConditionExpression: "attribute_not_exists(pk)" };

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

	const markerKey = (
		context: RepositoryContext,
		key: string,
		value: unknown,
	): ItemKey => ({
		pk: uniquePk(context.name, key),
		sk: sortKey(context, markerOf(value)),
	});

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

	const layouts = new WeakMap<RepositoryContext, readonly IndexLayout[]>();

	/**
	 * The declared indexes of `context` with their GSIs, by position (none
	 * when the table has no GSIs). Throws `InvalidRepositoryDeclaration` when
	 * the repository declares more indexes than the table has GSIs.
	 */
	function layoutOf(context: RepositoryContext): readonly IndexLayout[] {
		if (gsis === false) return [];
		const known = layouts.get(context);
		if (known) return known;
		const entries = Object.entries(context.indexes ?? {});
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
				if (index.orderBy !== undefined && sensitive.includes(index.orderBy))
					invalid(
						`The index "${name}" of "${context.name}" orders by a sensitive key.`,
					);
				return {
					name,
					gsi: gsis[position] as string,
					where: index.where,
					...(index.orderBy === undefined ? {} : { orderBy: index.orderBy }),
					hashed: index.where.some((key) => sensitive.includes(key)),
				};
			}),
		);
		layouts.set(context, layout);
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
			index.orderBy === undefined ? undefined : (data[index.orderBy] ?? null);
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
			const values = index.where.map((key) => data[key]);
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
			]),
		);
		[...keys].forEach((key, index) => {
			const value = data[key];
			const name = () => {
				names["#data"] = "data";
				names[`#k${index}`] = key;
			};
			if (!isPresent(value)) {
				name();
				values[":null"] = "NULL";
				conditions.push(
					`(attribute_not_exists(#data.#k${index}) OR attribute_type(#data.#k${index}, :null))`,
				);
			} else if (["string", "number", "boolean"].includes(typeof value)) {
				// Other values (objects) are not compared: the race is narrow.
				name();
				values[`:k${index}`] = value;
				conditions.push(`#data.#k${index} = :k${index}`);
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
	 * Brings the GSI keys of an item an `increment` just changed up to date,
	 * after the increment was applied: it must never reject, as the caller
	 * would repeat an increment that is already stored. A conflict repeats
	 * the index write only, from a fresh read of the row; a row that is gone has
	 * nothing left to repair (one soft-deleted or expired still holds its keys). Any other failure,
	 * or conflicts that outlast the attempts, are told through the logger and
	 * left for `app.migrate`, which writes the index keys again.
	 */
	async function syncIndexesAfterIncrement(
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
					operation: "increment",
					repository: context.name,
					error: reason instanceof Error ? reason.name : String(reason),
					message: reason instanceof Error ? reason.message : undefined,
					hint: "The increment was applied; the index keys of the item are stale. app.migrate repairs them.",
				});
			} catch {
				// A logger that throws must not undo an applied increment.
			}
			return;
		}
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

	/** The ids the markers of `key` point to, for each value. */
	async function markedIds(
		context: RepositoryContext,
		key: string,
		values: readonly unknown[],
	): Promise<unknown[]> {
		const markers = await getPairs(
			context,
			values.map((value) => {
				const sk = markerOf(value);
				return [
					byteLength(sk) <= MAX_SORT_KEY_BYTES
						? { pk: uniquePk(context.name, key), sk }
						: undefined,
					legacyMarkerKey(context, key, value),
				] as const;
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
		query: ProviderQuery,
	): Promise<RepositoryData[] | undefined> {
		const { limit, after } = query;
		if (limit === undefined || (query.offset ?? 0) !== 0) return undefined;
		if (!inIdOrder(query)) return undefined;
		// A GSI serves it: it reads the partition of the index instead.
		if (servedBy(context, query) !== undefined) return undefined;
		const where = query.where ?? {};
		if (where.id !== undefined) return undefined;
		if (markedKeys(context).some((key) => where[key] !== undefined))
			return undefined;
		const from = after?.[0];
		if (
			after !== undefined &&
			(typeof from !== "string" || byteLength(from) > MAX_SORT_KEY_BYTES)
		)
			return undefined;
		const rows: RepositoryData[] = [];
		if (limit <= 0) return rows;
		const expiry = expiryKeyOf(context);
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
					Limit: limit - rows.length,
					ExclusiveStartKey,
				}),
			);
			for (const item of page.Items ?? []) {
				const { data } = item as EntityItem;
				if (matchesQuery(data, query, expiry)) rows.push(data);
			}
			ExclusiveStartKey = page.LastEvaluatedKey;
		} while (ExclusiveStartKey && rows.length < limit);
		return rows;
	}

	/** A read through the GSI of a declared index: its partition, or none. */
	interface Served {
		readonly index: IndexLayout;
		/** `undefined` when the values cannot be a key: no item holds them. */
		readonly pk: string | undefined;
	}

	/**
	 * The declared index that serves `query` (`query.index`), when its GSI
	 * can: no condition on `id` or a marked unique key (read by key, strongly),
	 * and a present value by equality for each key of its `where`.
	 */
	function servedBy(
		context: RepositoryContext,
		query: ProviderQuery,
	): Served | undefined {
		if (query.index === undefined) return undefined;
		const where = query.where ?? {};
		if (where.id !== undefined) return undefined;
		if (markedKeys(context).some((key) => where[key] !== undefined))
			return undefined;
		const index = layoutOf(context).find((one) => one.name === query.index);
		if (index === undefined) return undefined;
		const values = index.where.map((key) => where[key]);
		if (!values.every((value) => isPresent(value) && !isMembership(value)))
			return undefined;
		const pk = indexPartitionOf(
			context.name,
			index.name,
			values.map(storable),
			index.hashed,
		);
		return {
			index,
			pk: byteLength(pk) > MAX_PARTITION_KEY_BYTES ? undefined : pk,
		};
	}

	/** One page of the GSI of `served`, from `start`, at most `limit` items. */
	function queryIndex(
		served: Served,
		forward: boolean,
		limit: number | undefined,
		start: Record<string, unknown> | undefined,
	) {
		const { pk: attribute } = gsiAttributes(served.index.gsi);
		return db.send(
			new QueryCommand({
				TableName,
				IndexName: served.index.gsi,
				KeyConditionExpression: "#pk = :pk",
				ExpressionAttributeNames: { "#pk": attribute },
				ExpressionAttributeValues: { ":pk": served.pk },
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
		query: ProviderQuery,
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
	 */
	function startOf(
		context: RepositoryContext,
		served: Served,
		query: ProviderQuery,
	): Record<string, unknown> | null | undefined {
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
		return {
			...entityKey(context, id),
			[pk]: served.pk,
			[sk]: indexSortKeyOf(order, id),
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
		query: ProviderQuery,
	): Promise<RepositoryData[] | undefined> {
		const served = servedBy(context, query);
		if (served === undefined || query.limit === undefined) return undefined;
		const start = startOf(context, served, query);
		if (start === undefined) return undefined;
		const offset = query.offset ?? 0;
		const need = offset + query.limit;
		const rows: RepositoryData[] = [];
		if (query.limit <= 0 || served.pk === undefined) return rows;
		const expiry = expiryKeyOf(context);
		let next: Record<string, unknown> | undefined = start ?? undefined;
		do {
			const page = await queryIndex(
				served,
				forwardOf(query),
				need - rows.length,
				next,
			);
			for (const item of page.Items ?? []) {
				const { data } = item as EntityItem;
				if (matchesQuery(data, query, expiry)) rows.push(data);
			}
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
		query: ProviderQuery,
		byIndex = true,
	): Promise<RepositoryData[]> {
		const where = query.where ?? {};
		const valuesOf = (condition: unknown): readonly unknown[] =>
			isMembership(condition) ? condition.in : [condition];
		if (where.id !== undefined) return getMany(context, valuesOf(where.id));
		for (const key of markedKeys(context)) {
			if (where[key] === undefined) continue;
			const values = valuesOf(where[key]);
			// A missing value has no marker: only a scan finds it.
			if (!values.every(isPresent)) continue;
			return getMany(context, await markedIds(context, key, values));
		}
		const served = byIndex ? servedBy(context, query) : undefined;
		if (served !== undefined) return indexRows(served, query);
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
				m: markersOf(data, markedKeys(context)),
				...indexAttributesOf(context, data),
			},
			...condition,
		},
	});

	const putMarker = (
		context: RepositoryContext,
		key: string,
		value: unknown,
		id: string,
	): TransactItem => ({
		Put: {
			TableName,
			Item: { ...markerKey(context, key, value), id },
			ConditionExpression: "attribute_not_exists(pk)",
		},
	});

	const deleteMarker = (
		context: RepositoryContext,
		key: string,
		value: unknown,
	): TransactItem => ({
		Delete: { TableName, Key: markerKey(context, key, value) },
	});

	/** A check, in a transaction, that no item is at `key`. */
	const absent = (key: ItemKey): TransactItem => ({
		ConditionCheck: { TableName, Key: key, ...NEW_ITEM },
	});

	/**
	 * Deletes the legacy marker at `key`, unless another entity than `id`
	 * holds it (a duplicate the old provider let in).
	 */
	const deleteLegacyMarker = (key: ItemKey, id: string): TransactItem => ({
		Delete: {
			TableName,
			Key: key,
			ConditionExpression: "attribute_not_exists(#id) OR #id = :id",
			ExpressionAttributeNames: { "#id": "id" },
			ExpressionAttributeValues: { ":id": id },
		},
	});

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
		const keys = markedKeys(context).filter((key) => isPresent(data[key]));
		const steps: Step[] = [[putEntity(context, data, NEW_ITEM), "entity"]];
		const old = legacyEntityKey(context, id);
		if (old !== undefined) steps.push([absent(old), "entity"]);
		for (const key of keys) {
			steps.push([putMarker(context, key, data[key], id), { key }]);
			const oldMarker = legacyMarkerKey(context, key, data[key]);
			if (oldMarker !== undefined) steps.push([absent(oldMarker), { key }]);
		}
		return writeSteps(context, steps);
	}

	/**
	 * Replaces `previous` by `data`, moving the markers of the unique values
	 * that changed. Gives `false` when the item changed since it was read (or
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
		const before = previous.data;
		const changed = markedKeys(context).filter(
			(key) =>
				isPresent(before[key]) !== isPresent(data[key]) ||
				(isPresent(data[key]) && markerOf(before[key]) !== markerOf(data[key])),
		);
		if (isLegacy(context, previous))
			return move(context, previous, data, equal);
		const removed = changed.filter((key) => isPresent(before[key]));
		const added = changed.filter((key) => isPresent(data[key]));
		const steps: Step[] = [
			[putEntity(context, data, unchanged(previous.m, equal)), "entity"],
			...removed.map(
				(key): Step => [deleteMarker(context, key, before[key]), "entity"],
			),
		];
		for (const key of added) {
			steps.push([putMarker(context, key, data[key], id), { key }]);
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
			steps.push([deleteLegacyMarker(oldMarker, id), { key }]);
		}
		for (const key of keys) {
			if (!isPresent(data[key])) continue;
			steps.push([putMarker(context, key, data[key], id), { key }]);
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
		for (const key of markedKeys(context)) {
			for await (const marker of itemsOf(legacyMarkerPk(context, key))) {
				const id = (marker as { readonly id?: unknown }).id;
				const owner =
					typeof id === "string" &&
					id.length > 0 &&
					byteLength(id) <= MAX_SORT_KEY_BYTES
						? id
						: undefined;
				// A failed condition leaves the marker: its legacy entity is
				// still there, or the marker changed meanwhile.
				await write(context, [
					...(owner === undefined ? [] : [absent({ pk, sk: owner })]),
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

	return {
		capabilities: Object.freeze({
			keyset: true,
			versioning: true,
			atomic: true,
			expiry: true,
			indexes: gsis !== false,
			[EXPECTED_ROW]: true,
		}),

		findOne: logged("findOne", async (context, given: ProviderQuery = {}) => {
			const query = presentQuery(given);
			if (query === undefined) return undefined;
			const one = { ...query, limit: Math.min(query.limit ?? 1, 1) };
			const current = !(await legacyHolds(context));
			const [first] =
				(current ? await pageInIndexOrder(context, one) : undefined) ??
				selectRows(
					await candidates(context, one, current),
					one,
					expiryKeyOf(context),
				);
			return first;
		}),

		findMany: logged("findMany", async (context, given: ProviderQuery = {}) => {
			const query = presentQuery(given);
			if (query === undefined) return [];
			// While legacy entities are left, pages read both partitions whole.
			if (await legacyHolds(context))
				return selectRows(
					await candidates(context, query, false),
					query,
					expiryKeyOf(context),
				);
			return (
				(await pageInIndexOrder(context, query)) ??
				(await pageInIdOrder(context, query)) ??
				selectRows(
					await candidates(context, query),
					query,
					expiryKeyOf(context),
				)
			);
		}),

		count: logged("count", async (context, given: ProviderQuery = {}) => {
			const query = presentQuery(given);
			if (query === undefined) return 0;
			const expiry = expiryKeyOf(context);
			const byIndex = !(await legacyHolds(context));
			return (await candidates(context, query, byIndex)).filter((data) =>
				matchesQuery(data, query, expiry),
			).length;
		}),

		insert: logged("insert", async (context, data: RepositoryData) => {
			const value = storable(data) as Record<string, unknown>;
			if (!(await create(context, value))) throw uniqueViolation(context, "id");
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

		remove: logged("remove", async (context, id: string) => {
			// Legacy markers another entity holds: left to it.
			const others = new Set<string>();
			for (let attempt = 1; attempt <= attempts; attempt++) {
				const previous =
					typeof id === "string" && id.length > 0
						? await getItem(context, id)
						: undefined;
				if (!previous) throw notFound(context, id);
				const keys = markedKeys(context).filter((key) =>
					isPresent(previous.data[key]),
				);
				const old = isLegacy(context, previous);
				const markers = keys.flatMap((key): TransactItem[] => {
					if (!old) return [deleteMarker(context, key, previous.data[key])];
					const at = legacyMarkerKey(context, key, previous.data[key]);
					return at === undefined || others.has(`${at.pk}\u0000${at.sk}`)
						? []
						: [deleteLegacyMarker(at, id)];
				});
				const failed = await write(context, [
					{
						Delete: {
							TableName,
							Key: { pk: previous.pk, sk: previous.sk },
							...unchanged(previous.m),
						},
					},
					...markers,
				]);
				if (failed === undefined) return;
				const marker = markers[failed - 1]?.Delete?.Key;
				if (marker) others.add(`${marker.pk}\u0000${marker.sk}`);
			}
			exhausted(context, "remove");
		}),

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
					readonly bounds?: Readonly<Record<string, IncrementBounds>>;
				} = {},
			) => {
				const marked = markedKeys(context);
				const set = storable(options.set ?? {}) as Record<string, unknown>;
				for (const key of [...Object.keys(deltas), ...Object.keys(set)]) {
					if (key === "id" || marked.includes(key)) {
						throw new InvalidRepositoryQuery({
							source: context.name,
							details: {
								reason: `increment cannot change the unique key "${key}" on DynamoDB.`,
							},
						});
					}
				}
				const bounds = options.bounds;
				const checkBounds = (values: Readonly<Record<string, unknown>>) => {
					if (bounds === undefined) return;
					const issues: {
						readonly code: "invalid_value";
						readonly path: readonly string[];
						readonly message: string;
						readonly source: string;
					}[] = [];
					for (const [key, limit] of Object.entries(bounds)) {
						const value = values[key];
						if (typeof value !== "number") continue;
						if (limit.minimum !== undefined && value < limit.minimum) {
							issues.push({
								code: "invalid_value",
								path: [key],
								message: `Expected at least ${limit.minimum}.`,
								source: context.name,
							});
						} else if (limit.maximum !== undefined && value > limit.maximum) {
							issues.push({
								code: "invalid_value",
								path: [key],
								message: `Expected at most ${limit.maximum}.`,
								source: context.name,
							});
						} else if (
							limit.exclusiveMinimum !== undefined &&
							value <= limit.exclusiveMinimum
						) {
							issues.push({
								code: "invalid_value",
								path: [key],
								message: `Expected more than ${limit.exclusiveMinimum}.`,
								source: context.name,
							});
						} else if (
							limit.exclusiveMaximum !== undefined &&
							value >= limit.exclusiveMaximum
						) {
							issues.push({
								code: "invalid_value",
								path: [key],
								message: `Expected less than ${limit.exclusiveMaximum}.`,
								source: context.name,
							});
						}
					}
					if (issues.length === 0) return;
					throw new InvalidRepositoryIncrement({
						source: context.name,
						details: {
							reason: `"${context.name}" cannot increment ${issues.map((issue) => `"${issue.path[0]}"`).join(", ")}.`,
							issues,
						},
					});
				};
				if (options.create !== undefined) {
					checkBounds({ ...options.create, id });
				}
				const names: Record<string, string> = {
					"#data": "data",
					"#deletedAt": "deletedAt",
				};
				const values: Record<string, unknown> = { ":null": "NULL" };
				const assignments: string[] = [];
				const conditions = [
					"attribute_exists(pk)",
					"(attribute_not_exists(#data.#deletedAt) OR attribute_type(#data.#deletedAt, :null))",
				];
				let boundCounter = 0;
				Object.entries(deltas).forEach(([key, delta], index) => {
					names[`#d${index}`] = key;
					values[`:d${index}`] = delta;
					values[":zero"] = 0;
					assignments.push(
						`#data.#d${index} = if_not_exists(#data.#d${index}, :zero) + :d${index}`,
					);
					const limit = bounds?.[key];
					if (limit !== undefined) {
						const addBound = (
							op: ">=" | "<=" | ">" | "<",
							boundValue: number,
							zeroOk: boolean,
						) => {
							const tag = `:b${boundCounter++}`;
							values[tag] = boundValue;
							conditions.push(
								zeroOk
									? `(attribute_not_exists(#data.#d${index}) OR #data.#d${index} ${op} ${tag})`
									: `(attribute_exists(#data.#d${index}) AND #data.#d${index} ${op} ${tag})`,
							);
						};
						if (limit.minimum !== undefined) {
							addBound(">=", limit.minimum - delta, delta >= limit.minimum);
						}
						if (limit.maximum !== undefined) {
							addBound("<=", limit.maximum - delta, delta <= limit.maximum);
						}
						if (limit.exclusiveMinimum !== undefined) {
							addBound(
								">",
								limit.exclusiveMinimum - delta,
								delta > limit.exclusiveMinimum,
							);
						}
						if (limit.exclusiveMaximum !== undefined) {
							addBound(
								"<",
								limit.exclusiveMaximum - delta,
								delta < limit.exclusiveMaximum,
							);
						}
					}
				});
				Object.entries(set).forEach(([key, value], index) => {
					if (Object.hasOwn(deltas, key)) return;
					names[`#s${index}`] = key;
					values[`:s${index}`] = value;
					assignments.push(`#data.#s${index} = :s${index}`);
				});
				const expiry = expiryKeyOf(context);
				if (expiry !== undefined) {
					// ISO 8601 dates of one format compare as strings.
					names["#expiry"] = expiry;
					values[":now"] = options.now ?? new Date().toISOString();
					conditions.push(
						"(attribute_not_exists(#data.#expiry) OR attribute_type(#data.#expiry, :null) OR #data.#expiry > :now)",
					);
				}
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
							await syncIndexesAfterIncrement(context, id, applied);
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
					const alive =
						stored !== undefined &&
						!isPresent(stored.data.deletedAt) &&
						!isExpired(context, stored.data, options.now);
					if (alive && assignments.length === 0) return stored.data;
					if (alive && isLegacy(context, stored)) {
						// Moved to its current key, then incremented there.
						await replace(context, stored, stored.data);
						continue;
					}
					if (alive && bounds !== undefined) {
						const next: Record<string, unknown> = { ...stored.data };
						for (const [key, delta] of Object.entries(deltas)) {
							const value = stored.data[key];
							next[key] = (typeof value === "number" ? value : 0) + delta;
						}
						checkBounds(next);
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
						await replace(
							context,
							stored,
							created,
							expiry === undefined || at === undefined
								? undefined
								: [[expiry, at]],
						)
					)
						return created;
				}
				return exhausted(context, "increment");
			},
		),

		async migrate(context?: RepositoryContext) {
			// DynamoDB has no schema: items keep every key of their data
			// (`$v` included), old versions are upgraded on read and rewritten
			// by the backfill of `app.migrate`, and the rows of a previous name
			// stay in its own partition (`E#<previous name>Repository`). What
			// it does write are the entities still in a legacy layout, moved
			// to the current keys, and the keys of the GSIs of declared
			// indexes, on the items written before an index was declared.
			if (context === undefined) return;
			await moveLegacy(context);
			if (layoutOf(context).length === 0) return;
			for await (const item of itemsOf(entityPk(context.name)))
				await syncIndexes(context, item);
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
