/**
 * The store of `docs/guarantees.md` this package serves, for
 * `scripts/gen-guarantees.ts`: a table of DynamoDB Local for each provider,
 * at `DYNAMODB_ENDPOINT`.
 */
import { dynamoDbProvider } from "../src/index";
import { dropTables, freshTable, localClient } from "./support";

export const dynamoStore = () => ({
	make: async () =>
		dynamoDbProvider({ table: await freshTable(), client: localClient }),
	close: dropTables,
});
