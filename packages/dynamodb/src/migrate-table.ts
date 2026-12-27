import {
	InvalidRepositoryDeclaration,
	RepositoryUniqueViolation,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { PutCommand, QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { counterPrefix, entityPk } from "./encoding";
import { writeFailureOf } from "./errors";
import {
	type DynamoDbLegacyLayout,
	type DynamoDbProviderOptions,
	documentClientOf,
	dynamoDbProvider,
} from "./provider";

export interface MigrateTableOptions {
	/** A `DynamoDBClient`, or a `DynamoDBDocumentClient` made from one. */
	readonly client: DynamoDbProviderOptions["client"];
	/** The table to read: left as it is. */
	readonly from: string;
	/** The table to write, in the layout of the package (it must exist). */
	readonly to: string;
	/**
	 * The repositories to copy: `{ entity, name, unique, indexes }`, as
	 * `repositoryOf` gives them to providers (`name` is the repository name,
	 * `EntryRepository` by default for `Entry`), with `sequences` for an
	 * entity that has them, whose counters are then copied too.
	 */
	readonly contexts: readonly RepositoryContext[];
	/** The layout of `from`; without it, only its items in the current layout are copied. */
	readonly legacy?: DynamoDbLegacyLayout;
	/** The GSIs of `to`, as the option `indexes` of `dynamoDbProvider`. */
	readonly indexes?: DynamoDbProviderOptions["indexes"];
}

/** What `migrateTable` did for one repository. */
export interface MigrateTableEntry {
	/** Entities written to `to`, with their markers. */
	readonly copied: number;
	/** Entities `to` already held, left as they are. */
	readonly existing: number;
}

export interface MigrateTableReport {
	/** By repository name. */
	readonly repositories: Readonly<Record<string, MigrateTableEntry>>;
}

const SOURCE = "dynamodb";

/**
 * Copies the entities of `contexts` from the table `from` (in the legacy
 * layout and in the current one) to the table `to` in the layout of the
 * package: each entity with its markers and the GSI keys of its declared
 * indexes, written as `insert` writes it. `from` is only read. An entity
 * `to` already holds is left as it is, so the copy runs again without
 * changing anything; a unique value held by another entity in `to` throws
 * `RepositoryUniqueViolation`. For applications that can stop writes, or
 * write to the new table once it is copied; the option `legacy` of
 * `dynamoDbProvider` moves a table in place, with the application running.
 */
export async function migrateTable(
	options: MigrateTableOptions,
): Promise<MigrateTableReport> {
	const { from, to, contexts, legacy } = options ?? ({} as MigrateTableOptions);
	if (
		typeof from !== "string" ||
		from.length === 0 ||
		typeof to !== "string" ||
		to.length === 0 ||
		from === to ||
		!Array.isArray(contexts)
	)
		throw new InvalidRepositoryDeclaration({
			source: SOURCE,
			details: {
				reason:
					"Expected { client, from, to, contexts } with two distinct table names and a list of repository contexts.",
			},
		});
	const db = documentClientOf(options.client);
	const target = dynamoDbProvider({
		table: to,
		client: db,
		...(options.indexes === undefined ? {} : { indexes: options.indexes }),
	});
	const repositories: Record<string, MigrateTableEntry> = {};
	/** Copies the counters of the sequences of `context`; one that is higher in `to` is kept. */
	const copyCounters = async (context: RepositoryContext): Promise<void> => {
		const prefix = counterPrefix(context.name);
		let ExclusiveStartKey: Record<string, unknown> | undefined;
		do {
			const page = await db.send(
				new ScanCommand({
					TableName: from,
					FilterExpression: "begins_with(pk, :prefix)",
					ExpressionAttributeValues: { ":prefix": prefix },
					ConsistentRead: true,
					ExclusiveStartKey,
				}),
			);
			for (const item of page.Items ?? []) {
				if (!String(item.pk).startsWith(prefix)) continue;
				// What it says is of the rows of the table it is in.
				if (item.filled !== undefined) continue;
				try {
					await db.send(
						new PutCommand({
							TableName: to,
							Item: item,
							...(item.n === undefined
								? {}
								: {
										ConditionExpression: "attribute_not_exists(pk) OR #n < :n",
										ExpressionAttributeNames: { "#n": "n" },
										ExpressionAttributeValues: { ":n": item.n },
									}),
						}),
					);
				} catch (error) {
					if (writeFailureOf(error)?.kind !== "condition") throw error;
				}
			}
			ExclusiveStartKey = page.LastEvaluatedKey;
		} while (ExclusiveStartKey);
	};
	for (const given of contexts) {
		if (given.sequences !== undefined) await copyCounters(given);
		// A row is copied as it is, without a number when it has none.
		const { sequences: _, ...context } = given;
		let copied = 0;
		let existing = 0;
		// The current layout first: an id in both layouts keeps the current item.
		const partitions = [entityPk(context.name)];
		const old = legacy?.entityPk(context);
		if (typeof old === "string" && old.length > 0 && old !== partitions[0])
			partitions.push(old);
		for (const pk of partitions) {
			let ExclusiveStartKey: Record<string, unknown> | undefined;
			do {
				const page = await db.send(
					new QueryCommand({
						TableName: from,
						KeyConditionExpression: "pk = :pk",
						ExpressionAttributeValues: { ":pk": pk },
						ConsistentRead: true,
						ExclusiveStartKey,
					}),
				);
				for (const item of page.Items ?? []) {
					const { data } = item as { data?: Record<string, unknown> };
					if (typeof data !== "object" || data === null) continue;
					try {
						await target.insert(context, data);
						copied += 1;
					} catch (error) {
						if (
							error instanceof RepositoryUniqueViolation &&
							(error.details as { key?: unknown }).key === "id"
						)
							existing += 1;
						else throw error;
					}
				}
				ExclusiveStartKey = page.LastEvaluatedKey;
			} while (ExclusiveStartKey);
		}
		repositories[context.name] = { copied, existing };
	}
	return { repositories };
}
