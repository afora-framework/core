export {
	DynamoDbDuplicateInTenant,
	DynamoDbLimitExceeded,
	DynamoDbRetriesExhausted,
} from "./exceptions";
export type {
	MigrateTableEntry,
	MigrateTableOptions,
	MigrateTableReport,
} from "./migrate-table";
export { migrateTable } from "./migrate-table";
export type {
	DynamoDbLegacyLayout,
	DynamoDbProvider,
	DynamoDbProviderOptions,
} from "./provider";
export { dynamoDbProvider } from "./provider";

/** The provider catalog entries for `afora-codegen --providers`. */
export const providers = [
	{ name: "dynamodb", module: "@afora/dynamodb", export: "dynamoDbProvider" },
] as const;
