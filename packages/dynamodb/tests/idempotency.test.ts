import { afterAll, describe, expect, test } from "bun:test";
import { idempotencyContract } from "@afora/core/experimental";
import { recorded } from "../../../tests/support/record";
import { dynamoDbProvider } from "../src/index";
import { dropTables, endpoint, freshTable, localClient } from "./support";

afterAll(dropTables);

describe.skipIf(!endpoint)("idempotent operations on DynamoDB", () => {
	idempotencyContract(
		recorded("dynamodb", { describe, it: test, expect }),
		async () =>
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
		{ transactions: false },
	);
});
