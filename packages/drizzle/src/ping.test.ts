import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzleProvider } from "./index";

test("ping resolves while the database answers and rejects once it is closed (#680)", async () => {
	const client = new Database(":memory:");
	const provider = drizzleProvider({ db: drizzle(client), tables: {} });
	await provider.ping?.();
	expect(provider.ping).toBeDefined();
	client.close();
	await expect(provider.ping?.()).rejects.toThrow();
});
