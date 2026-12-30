import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { deliveryContract } from "@afora/core/experimental";
import { recorded } from "../../../tests/support/record";
import { dynamoDbProvider } from "../src/index";
import { dropTables, endpoint, freshTable, localClient } from "./support";

// The case of the 1,000 deliveries makes thousands of requests.
setDefaultTimeout(120_000);

afterAll(dropTables);

describe.skipIf(!endpoint)("the deliveries on DynamoDB", () => {
	deliveryContract(
		recorded("dynamodb", { describe, it: test, expect }),
		async () =>
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
	);
});
