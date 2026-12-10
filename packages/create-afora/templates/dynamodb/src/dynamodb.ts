import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

const production = process.env.NODE_ENV === "production";

/** TABLE_NAME, else a table of its own for each run of `bun test`, else accounts. */
export const table =
	process.env.TABLE_NAME ??
	(process.env.NODE_ENV === "test"
		? `accounts-test-${process.pid}`
		: "accounts");

/**
 * DynamoDB Local outside production (DYNAMODB_ENDPOINT, by default
 * http://localhost:8000, which takes any credentials); in production, the
 * region and credentials of the AWS SDK defaults.
 */
export const client = production
	? new DynamoDBClient({})
	: new DynamoDBClient({
			endpoint: process.env.DYNAMODB_ENDPOINT ?? "http://localhost:8000",
			region: "local",
			credentials: { accessKeyId: "local", secretAccessKey: "local" },
		});
