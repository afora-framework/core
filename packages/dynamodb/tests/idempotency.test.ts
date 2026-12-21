import { afterAll, describe, expect, test } from "bun:test";
import { idempotencyContract } from "@afora/core/experimental";
import { dynamoDbProvider } from "../src/index";
import { dropTables, endpoint, freshTable, localClient } from "./support";

afterAll(dropTables);

describe.skipIf(!endpoint)("idempotent operations on DynamoDB", () => {
	idempotencyContract(
		{ describe, it: test, expect },
		async () =>
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
		{ transactions: false },
	);
});
