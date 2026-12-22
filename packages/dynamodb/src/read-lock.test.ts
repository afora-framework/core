import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidUseCaseStep,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "./index";

class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}

describe("lock on DynamoDB", () => {
	test("is refused when the use case is declared, before any call (#606)", () => {
		const Notes = repositoryOf({
			entity: Note,
			actions: ["findById"],
			provider: dynamoDbProvider({
				table: "notes",
				// Never reached: the declaration is refused first.
				client: new DynamoDBClient({ region: "local" }),
			}),
		});
		const declare = (lock?: true) => () =>
			useCaseOf({
				name: "ReadNote",
				blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
				response: blueprintOf(() => ({})),
				dependencies: { notes: Notes },
				steps: [
					{ find: "notes.findById", args: ["$input.id"], lock },
					{ return: {} },
				].map((step) => JSON.parse(JSON.stringify(step))),
			});
		expect(declare()).not.toThrow();
		expect(declare(true)).toThrow(InvalidUseCaseStep);
		expect(declare(true)).toThrow("capabilities.locks");
	});
});
