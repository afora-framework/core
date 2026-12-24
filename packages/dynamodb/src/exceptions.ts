import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * A write or a value goes past a limit of DynamoDB: a transaction of more
 * than 100 items, or a unique value whose marker key passes 1024 bytes.
 * `source` is the repository name.
 */
export const DynamoDbLimitExceeded = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "DynamoDbLimitExceeded",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * DynamoDB kept refusing a request after every attempt: keys left
 * unprocessed by `BatchGetItem` (throttling), or a transaction cancelled by
 * conflicting ones. `source` is the repository name.
 */
export const DynamoDbRetriesExhausted = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "DynamoDbRetriesExhausted",
	message: ({
		operation,
		attempts,
	}: {
		readonly operation: string;
		readonly attempts: number;
	}) => `DynamoDB ${operation} did not complete after ${attempts} attempts.`,
});

/**
 * Two rows of one tenant hold the same value of a unique key, found while
 * `app.migrate` moved the markers of a repository that became scoped (or
 * whose scope changed). `key` is the unique key and `ids` the two rows, of
 * which one must change or go; the value is left out. `source` is the
 * repository name.
 */
export const DynamoDbDuplicateInTenant = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "DynamoDbDuplicateInTenant",
	message: (
		{ key, ids }: { readonly key: string; readonly ids: readonly string[] },
		source,
	) =>
		`The rows ${ids.map((id) => `"${id}"`).join(" and ")} of "${source}" hold the same "${key}" in one tenant: change or remove one of them, then run app.migrate again.`,
});
