import { afterAll } from "bun:test";
import {
	encryptedRowCases,
	watched,
} from "../../../tests/support/encrypted-rows";
import { dynamoDbProvider } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	miniDynamo,
} from "./support";

encryptedRowCases("the in-memory table", async () =>
	watched(dynamoDbProvider({ table: "t", client: miniDynamo().client })),
);

if (endpoint) {
	afterAll(dropTables);
	encryptedRowCases("DynamoDB Local", async () =>
		watched(
			dynamoDbProvider({ table: await freshTable(), client: localClient }),
		),
	);
}
