/** One process of `processes.test.ts`: claims the index and writes to it. */
import { sqliteVectorStore } from "@afora/vector-sqlite";
import "./setup";

const [path, name, count] = process.argv.slice(2) as [string, string, string];
const store = sqliteVectorStore({ path });
await store.claim({ embedder: "test", dimensions: 3 });
for (let at = 0; at < Number(count); at++) {
	await store.upsert([
		{ id: `${name}-${at}`, vector: [1, 0, 0], metadata: { writer: name } },
	]);
	// reads between the writes, its own and those of the other
	await store.search([1, 0, 0], { limit: 5 });
}
store.close();
