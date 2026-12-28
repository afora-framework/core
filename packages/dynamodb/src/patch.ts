import { InvalidRepositoryQuery } from "@afora/core";
import {
	localizedPathOf,
	type ProviderPatchOptions,
	type RepositoryContext,
	type RepositoryData,
} from "@afora/core/adapters";
import {
	type DynamoDBDocumentClient,
	UpdateCommand,
	type UpdateCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { ItemKey } from "./batch";
import {
	byteLength,
	isPresent,
	MAX_SORT_KEY_BYTES,
	SCOPED_MARKERS,
	storable,
} from "./encoding";
import { backoffOf, writeFailureOf } from "./errors";

/** The most values an `IN` of DynamoDB takes. */
const MAX_IN = 100;

/** The part of a stored item a patch reads. */
interface PatchedItem extends ItemKey {
	readonly data: Readonly<Record<string, unknown>>;
}

/** What `patch` uses of the provider. */
interface PatchHost<Item extends PatchedItem> {
	readonly db: DynamoDBDocumentClient;
	readonly TableName: string;
	readonly attempts: number;
	readonly baseDelayMs: number;
	readonly sleep: (ms: number) => Promise<void>;
	readonly keyOf: (context: RepositoryContext, id: string) => ItemKey;
	/** Throws when a repository with a scope has rows its markers were not moved for. */
	readonly assertMoved: (context: RepositoryContext) => Promise<void>;
	/** Throws when a value of `set` is longer than the key of an index holds. */
	readonly assertIndexable: (
		context: RepositoryContext,
		set: Readonly<Record<string, unknown>>,
		id: string,
	) => void;
	readonly getItem: (
		context: RepositoryContext,
		id: string,
	) => Promise<Item | undefined>;
	/**
	 * What to do with a stored row the write did not match: `true` when it was
	 * moved from a legacy layout, and the write runs again.
	 */
	readonly moved: (context: RepositoryContext, item: Item) => Promise<boolean>;
	/** Writes the GSI keys of a patched row. The patch is stored, so it never rejects. */
	readonly syncIndexes: (
		context: RepositoryContext,
		id: string,
		applied: Item,
	) => Promise<void>;
	readonly exhausted: (context: RepositoryContext, operation: string) => never;
}

/** Refuses a key one write cannot change: those the markers, other items, are made of. */
function assertPatchable(
	{ name, scope, unique }: RepositoryContext,
	keys: readonly string[],
): void {
	for (const key of keys) {
		if (key !== scope?.key && !unique.includes(key)) continue;
		throw new InvalidRepositoryQuery({
			source: name,
			details: {
				reason:
					key === scope?.key
						? `patch cannot change the key of the scope, "${key}".`
						: `patch cannot change the unique key "${key}" on DynamoDB, whose marker is another item: use findById, change and update.`,
			},
		});
	}
}

/** The one conditional `UpdateItem` of a patch, or `undefined` when no row can match it. */
function patchInputOf(
	context: RepositoryContext,
	set: Readonly<Record<string, unknown>>,
	{ where = {}, absent = [], clear = [], versioned, now }: ProviderPatchOptions,
):
	| Pick<
			UpdateCommandInput,
			| "UpdateExpression"
			| "ConditionExpression"
			| "ExpressionAttributeNames"
			| "ExpressionAttributeValues"
	  >
	| undefined {
	const names: Record<string, string> = { "#data": "data" };
	const values: Record<string, unknown> = {};
	const named = new Map<string, string>();
	/** The path of `key` in the item. */
	const aliasOf = (part: string): string => {
		const name = named.get(part) ?? `#k${named.size}`;
		named.set(part, name);
		names[name] = part;
		return name;
	};
	const at = (key: string): string => {
		// One language of a localized field is read inside its map.
		const path = localizedPathOf(context.entity, key);
		return path === undefined
			? `#data.${aliasOf(key)}`
			: `#data.${aliasOf(path.base)}.${aliasOf(path.language)}`;
	};
	const valued = (value: unknown): string => {
		const name = `:v${Object.keys(values).length}`;
		values[name] = value;
		return name;
	};
	const nothing = valued("NULL");
	const missing = (key: string): string =>
		`(attribute_not_exists(${at(key)}) OR attribute_type(${at(key)}, ${nothing}))`;

	const assignments = Object.entries(set).map(
		([key, value]) => `${at(key)} = ${valued(value)}`,
	);
	if (versioned) {
		const one = valued(1);
		const version = at("version");
		assignments.push(`${version} = if_not_exists(${version}, ${one}) + ${one}`);
	}
	const update = [
		...(assignments.length === 0 ? [] : [`SET ${assignments.join(", ")}`]),
		...(clear.length === 0 ? [] : [`REMOVE ${clear.map(at).join(", ")}`]),
	].join(" ");

	const conditions = ["attribute_exists(pk)", missing("deletedAt")];
	const { scope, expiry } = context;
	if (scope === undefined) {
		// Not the row of a scoped repository: see assertMarkers.
		names["#m"] = "m";
		conditions.push(
			`(attribute_not_exists(#m) OR NOT begins_with(#m, ${valued(SCOPED_MARKERS)}))`,
		);
	} else if (scope.value !== undefined) {
		conditions.push(`${at(scope.key)} = ${valued(scope.value)}`);
	}
	if (expiry !== undefined) {
		// ISO 8601 dates of one format compare as strings.
		const limit = valued(now ?? new Date().toISOString());
		conditions.push(`(${missing(expiry.key)} OR ${at(expiry.key)} > ${limit})`);
	}
	for (const key of absent) conditions.push(missing(key));
	for (const [key, condition] of Object.entries(where)) {
		const given = (condition as { readonly in?: unknown } | null)?.in;
		const wanted = (Array.isArray(given) ? given : [condition]).filter(
			isPresent,
		);
		// A missing value matches no row.
		if (wanted.length === 0) return undefined;
		const some: string[] = [];
		for (let from = 0; from < wanted.length; from += MAX_IN) {
			const list = wanted
				.slice(from, from + MAX_IN)
				.map((value) => valued(storable(value)));
			some.push(`${at(key)} IN (${list.join(", ")})`);
		}
		conditions.push(`(${some.join(" OR ")})`);
	}
	return {
		...(update === "" ? {} : { UpdateExpression: update }),
		ConditionExpression: conditions.join(" AND "),
		ExpressionAttributeNames: names,
		ExpressionAttributeValues: values,
	};
}

/**
 * `patch` over DynamoDB: one `UpdateItem` with every condition in it, then the
 * keys of the GSIs. A patch that was applied is never sent again: only the
 * write of the keys is.
 */
export function patchOver<Item extends PatchedItem>(host: PatchHost<Item>) {
	const { db, TableName, attempts, baseDelayMs, sleep } = host;

	return async (
		context: RepositoryContext,
		id: string | number,
		given: RepositoryData,
		options: ProviderPatchOptions = {},
	): Promise<RepositoryData | undefined> => {
		const set = storable(given) as Record<string, unknown>;
		assertPatchable(context, [...Object.keys(set), ...(options.clear ?? [])]);
		if (
			typeof id !== "string" ||
			id.length === 0 ||
			byteLength(id) > MAX_SORT_KEY_BYTES
		) {
			return undefined;
		}
		host.assertIndexable(context, set, id);
		const input = patchInputOf(context, set, options);
		if (input === undefined) return undefined;
		await host.assertMoved(context);
		for (let attempt = 1; attempt <= attempts; attempt++) {
			let applied: Item;
			try {
				const { Attributes } = await db.send(
					new UpdateCommand({
						TableName,
						Key: host.keyOf(context, id),
						...input,
						ReturnValues: "ALL_NEW",
					}),
				);
				applied = Attributes as Item;
			} catch (error) {
				const failure = writeFailureOf(error);
				if (failure === undefined) throw error;
				if (failure.kind === "conflict") {
					await sleep(backoffOf(attempt, baseDelayMs));
					continue;
				}
				const stored = await host.getItem(context, id);
				if (stored !== undefined && (await host.moved(context, stored))) {
					continue;
				}
				return undefined;
			}
			await host.syncIndexes(context, id, applied);
			return applied.data;
		}
		return host.exhausted(context, "patch");
	};
}
