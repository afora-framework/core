import { expect, test } from "bun:test";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "./index";

test("ping rejects when no table answers at the endpoint (#680)", async () => {
	const provider = dynamoDbProvider({
		client: new DynamoDBClient({
			endpoint: "http://127.0.0.1:1",
			region: "local",
			credentials: { accessKeyId: "local", secretAccessKey: "local" },
			maxAttempts: 1,
		}),
		table: "nowhere",
	});
	await expect(provider.ping?.()).rejects.toThrow();
});
