import { afterAll, describe, expect, test } from "bun:test";
import { auditContract } from "@afora/core/experimental";
import { dynamoDbProvider } from "../src/index";
import { dropTables, endpoint, freshTable, localClient } from "./support";

afterAll(dropTables);

describe.skipIf(!endpoint)("the audit log on DynamoDB", () => {
	auditContract(
		{ describe, it: test, expect },
		async () =>
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
		{ transactions: false },
	);
});
