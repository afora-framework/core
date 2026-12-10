import {
	CreateTableCommand,
	type DynamoDBClient,
	ResourceInUseException,
	waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";

const GSIS = [1, 2, 3, 4, 5];

/**
 * Creates the table @afora/dynamodb stores every repository in: string `pk`
 * and `sk`, and the five GSIs of declared indexes. A table that exists is
 * left as it is.
 */
export async function createTable(
	client: DynamoDBClient,
	table: string,
): Promise<void> {
	try {
		await client.send(
			new CreateTableCommand({
				TableName: table,
				BillingMode: "PAY_PER_REQUEST",
				AttributeDefinitions: [
					{ AttributeName: "pk", AttributeType: "S" },
					{ AttributeName: "sk", AttributeType: "S" },
					...GSIS.flatMap((n) => [
						{ AttributeName: `gsi${n}pk`, AttributeType: "S" as const },
						{ AttributeName: `gsi${n}sk`, AttributeType: "S" as const },
					]),
				],
				KeySchema: [
					{ AttributeName: "pk", KeyType: "HASH" },
					{ AttributeName: "sk", KeyType: "RANGE" },
				],
				GlobalSecondaryIndexes: GSIS.map((n) => ({
					IndexName: `gsi${n}`,
					KeySchema: [
						{ AttributeName: `gsi${n}pk`, KeyType: "HASH" as const },
						{ AttributeName: `gsi${n}sk`, KeyType: "RANGE" as const },
					],
					Projection: { ProjectionType: "ALL" as const },
				})),
			}),
		);
	} catch (error) {
		if (!(error instanceof ResourceInUseException)) throw error;
	}
	await waitUntilTableExists({ client, maxWaitTime: 60 }, { TableName: table });
}

if (import.meta.main) {
	const { client, table } = await import("../src/dynamodb.ts");
	await createTable(client, table);
	console.log(`The table ${table} is ready.`);
}
