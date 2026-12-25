import { expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
} from "@afora/core";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "../src";

test("aggregate is refused when the repository is declared, before a request (#663)", () => {
	let requests = 0;
	const client = new DynamoDBClient({
		region: "local",
		credentials: { accessKeyId: "a", secretAccessKey: "b" },
		requestHandler: {
			handle: async () => {
				requests += 1;
				throw new Error("no request is expected");
			},
		},
	});
	const provider = dynamoDbProvider({ client, table: "t" });
	class Order extends entityOf(
		blueprintOf((ctx) => ({ total: ctx.integer })),
	) {}
	const declare = () =>
		repositoryOf({
			entity: Order,
			actions: ["create", "aggregate"],
			provider,
		});
	expect(declare).toThrow(InvalidRepositoryDeclaration);
	expect(declare).toThrow("capabilities.aggregates");
	expect(requests).toBe(0);
});
