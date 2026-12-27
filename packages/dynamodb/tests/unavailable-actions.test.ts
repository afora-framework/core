import { expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
} from "@afora/core";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "../src";

test.each([
	["aggregate", "capabilities.aggregates", 663],
	["patchMany", "capabilities.many", 664],
	["incrementMany", "capabilities.many", 664],
	["deleteMany", "capabilities.many", 664],
	["search", "capabilities.search", 662],
] as const)(
	"%s is refused when the repository is declared, before a request (%s, #%i)",
	(action, capability) => {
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
			blueprintOf((ctx) => ({ total: ctx.integer, note: ctx.string })),
			{ change: ["total"] },
		) {}
		const declare = () =>
			repositoryOf({
				entity: Order,
				actions: ["create", action],
				provider,
				...(action === "search" && {
					indexes: { words: { where: [], search: ["note"] } },
				}),
			});
		expect(declare).toThrow(InvalidRepositoryDeclaration);
		expect(declare).toThrow(capability);
		expect(requests).toBe(0);
	},
);
