import {
	Exception,
	type ILogger,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "@afora/core";
import type {
	IRepositoryProvider,
	ProviderQuery,
	RepositoryContext,
	RepositoryData,
} from "@afora/core/adapters";
import { matchesQuery, selectRows } from "@afora/core/adapters";
import type { DynamoDBClient } from "@aws-sdk/client-dynamodb";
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
	indexPartitionOf,
	indexSortKeyOf,
	isPresent,
	MAX_PARTITION_KEY_BYTES,
	MAX_SORT_KEY_BYTES,
	markerOf,
	markersOf,
	storable,
	uniquePk,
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
	 * afora's own (`warn`, `dynamodb.error`) are told; an application's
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
	 * backfill. See the README.
	 */
	migrate(context?: RepositoryContext): Promise<void>;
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
 * The item still holds the markers `m` (no write moved them since it was
 * read) and, for each of `equal`, the value given.
 */
function unchanged(
	m: string | undefined,
	equal: readonly (readonly [string, unknown])[] = [],
): Condition {
	const names: Record<string, string> = { "#m": "m" };
	const values: Record<string, unknown> = {};
	const parts = [
		"attribute_exists(pk)",
		m === undefined ? "attribute_not_exists(#m)" : "#m = :m",
	];
	if (m !== undefined) values[":m"] = m;
	equal.forEach(([key, value], index) => {
		names["#data"] = "data";
		names[`#e${index}`] = key;
		values[`:e${index}`] = value;
		parts.push(`#data.#e${index} = :e${index}`);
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

/** The attributes holding the keys of an item in `gsi`. */
const gsiAttributes = (gsi: string) =>
	({ pk: `${gsi}pk`, sk: `${gsi}sk` }) as const;

function documentClientOf(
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
		const layout = Object.freeze(
			entries.map(([name, index], position) => ({
				name,
				gsi: gsis[position] as string,
				where: index.where,
				...(index.orderBy === undefined ? {} : { orderBy: index.orderBy }),
			})),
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
		const pk = indexPartitionOf(context.name, index.name, values.map(storable));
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

	// ── reads ───────────────────────────────────────────────────────────────

	async function getItem(
		context: RepositoryContext,
		id: string,
	): Promise<EntityItem | undefined> {
		const { Item } = await db.send(
			new GetCommand({
				TableName,
				Key: entityKey(context, id),
				ConsistentRead: true,
			}),
		);
		return Item as EntityItem | undefined;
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
		const items = (await batchGet(
			context,
			unique.map((id) => entityKey(context, id)),
		)) as unknown as EntityItem[];
		return items
			.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0))
			.map((item) => item.data);
	}

	/** The ids the markers of `key` point to, for each value. */
	async function markedIds(
		context: RepositoryContext,
		key: string,
		values: readonly unknown[],
	): Promise<unknown[]> {
		const keys = new Map<string, ItemKey>();
		for (const value of values) {
			const sk = markerOf(value);
			if (byteLength(sk) <= MAX_SORT_KEY_BYTES)
				keys.set(sk, { pk: uniquePk(context.name, key), sk });
		}
		const markers = await batchGet(context, [...keys.values()]);
		return markers.map((marker) => marker.id);
	}

	async function partition(
		context: RepositoryContext,
	): Promise<RepositoryData[]> {
		const rows: RepositoryData[] = [];
		let ExclusiveStartKey: Record<string, unknown> | undefined;
		do {
			const page = await db.send(
				new QueryCommand({
					TableName,
					KeyConditionExpression: "pk = :pk",
					ExpressionAttributeValues: { ":pk": entityPk(context.name) },
					ConsistentRead: true,
					ExclusiveStartKey,
				}),
			);
			for (const item of page.Items ?? []) rows.push((item as EntityItem).data);
			ExclusiveStartKey = page.LastEvaluatedKey;
		} while (ExclusiveStartKey);
		return rows;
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
		const pk = indexPartitionOf(context.name, index.name, values.map(storable));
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
	 * markers of a unique key, or the whole partition. The caller filters them.
	 */
	async function candidates(
		context: RepositoryContext,
		query: ProviderQuery,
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
		const served = servedBy(context, query);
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

	/**
	 * Inserts `data` with its markers. Gives `false` when an item already holds
	 * its id, and throws `RepositoryUniqueViolation` for another unique key.
	 */
	async function create(
		context: RepositoryContext,
		data: Record<string, unknown>,
	): Promise<boolean> {
		const id = idOf(context, data);
		const keys = markedKeys(context).filter((key) => isPresent(data[key]));
		const failed = await write(context, [
			putEntity(context, data, NEW_ITEM),
			...keys.map((key) => putMarker(context, key, data[key], id)),
		]);
		if (failed === undefined) return true;
		if (failed === 0) return false;
		throw uniqueViolation(context, keys[failed - 1] as string);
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
		equal?: readonly (readonly [string, unknown])[],
	): Promise<boolean> {
		const id = idOf(context, data);
		const before = previous.data;
		const changed = markedKeys(context).filter(
			(key) =>
				isPresent(before[key]) !== isPresent(data[key]) ||
				(isPresent(data[key]) && markerOf(before[key]) !== markerOf(data[key])),
		);
		const removed = changed.filter((key) => isPresent(before[key]));
		const added = changed.filter((key) => isPresent(data[key]));
		const failed = await write(context, [
			putEntity(context, data, unchanged(previous.m, equal)),
			...removed.map((key) => deleteMarker(context, key, before[key])),
			...added.map((key) => putMarker(context, key, data[key], id)),
		]);
		if (failed === undefined) return true;
		if (failed === 0) return false;
		throw uniqueViolation(context, added[failed - 1 - removed.length] ?? "id");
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
		}),

		findOne: logged("findOne", async (context, given: ProviderQuery = {}) => {
			const query = presentQuery(given);
			if (query === undefined) return undefined;
			const one = { ...query, limit: Math.min(query.limit ?? 1, 1) };
			const [first] =
				(await pageInIndexOrder(context, one)) ??
				selectRows(await candidates(context, one), one, expiryKeyOf(context));
			return first;
		}),

		findMany: logged("findMany", async (context, given: ProviderQuery = {}) => {
			const query = presentQuery(given);
			if (query === undefined) return [];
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
			return (await candidates(context, query)).filter((data) =>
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
				options: { readonly expectedVersion?: number } = {},
			) => {
				const value = storable(data) as Record<string, unknown>;
				const id = idOf(context, value);
				const expected = options.expectedVersion;
				for (let attempt = 1; attempt <= attempts; attempt++) {
					const previous = await getItem(context, id);
					if (!previous) throw notFound(context, id);
					const actual = previous.data.version;
					if (expected !== undefined && actual !== expected) {
						throw new RepositoryConcurrencyConflict({
							source: context.name,
							details: {
								id,
								expected,
								...(typeof actual === "number" ? { actual } : {}),
							},
						});
					}
					const equal =
						expected === undefined
							? undefined
							: ([["version", expected]] as const);
					if (await replace(context, previous, value, equal)) return;
				}
				exhausted(context, "update");
			},
		),

		remove: logged("remove", async (context, id: string) => {
			for (let attempt = 1; attempt <= attempts; attempt++) {
				const previous =
					typeof id === "string" && id.length > 0
						? await getItem(context, id)
						: undefined;
				if (!previous) throw notFound(context, id);
				const keys = markedKeys(context).filter((key) =>
					isPresent(previous.data[key]),
				);
				const failed = await write(context, [
					{
						Delete: {
							TableName,
							Key: entityKey(context, id),
							...unchanged(previous.m),
						},
					},
					...keys.map((key) => deleteMarker(context, key, previous.data[key])),
				]);
				if (failed === undefined) return;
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
							await syncIndexes(context, Attributes as EntityItem);
							return (Attributes as EntityItem).data;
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
			// it does write are the keys of the GSIs of declared indexes, on
			// the items written before an index was declared.
			if (context === undefined || layoutOf(context).length === 0) return;
			let ExclusiveStartKey: Record<string, unknown> | undefined;
			do {
				const page = await db.send(
					new QueryCommand({
						TableName,
						KeyConditionExpression: "pk = :pk",
						ExpressionAttributeValues: { ":pk": entityPk(context.name) },
						ConsistentRead: true,
						ExclusiveStartKey,
					}),
				);
				for (const item of page.Items ?? [])
					await syncIndexes(context, item as EntityItem);
				ExclusiveStartKey = page.LastEvaluatedKey;
			} while (ExclusiveStartKey);
		},
	} as DynamoDbProvider;
}
