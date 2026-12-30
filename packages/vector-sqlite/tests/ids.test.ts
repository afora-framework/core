import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { InvalidRetrieval } from "@afora/rag/experimental";
import { sqliteVectorStore } from "@afora/vector-sqlite";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

const filled = async () => {
	const store = sqliteVectorStore({
		path: join(temporaryFolder(), "vectors.db"),
	});
	await store.claim({ embedder: "test", dimensions: 3 });
	await store.upsert(
		["d", "a", "e", "c", "b"].map((id) => ({
			id,
			vector: [1, 0, 0],
			metadata: {
				kind: id < "d" ? "entity" : "useCase",
				tags: [id, "all"],
			},
		})),
	);
	return store;
};

describe("ids of sqliteVectorStore (#398)", () => {
	test("gives the ids that match the filter, in the order of the id (#398)", async () => {
		const store = await filled();
		expect(await store.ids({ limit: 10 })).toEqual(["a", "b", "c", "d", "e"]);
		expect(await store.ids({ filter: { kind: "entity" }, limit: 10 })).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(
			await store.ids({ filter: { kind: "useCase", tags: "e" }, limit: 10 }),
		).toEqual(["e"]);
		expect(await store.ids({ filter: { kind: "none" }, limit: 10 })).toEqual(
			[],
		);
	});

	test("goes on after the id given, one that is gone too (#398)", async () => {
		const store = await filled();
		expect(await store.ids({ filter: { tags: "all" }, limit: 2 })).toEqual([
			"a",
			"b",
		]);
		await store.remove(["b"]);
		expect(
			await store.ids({ filter: { tags: "all" }, after: "b", limit: 2 }),
		).toEqual(["c", "d"]);
		expect(await store.ids({ after: "e", limit: 2 })).toEqual([]);
		expect(await store.ids({ after: "", limit: 1 })).toEqual(["a"]);
	});

	test("answers [] while empty, and refuses a limit as search does (#398)", async () => {
		const empty = sqliteVectorStore({
			path: join(temporaryFolder(), "vectors.db"),
		});
		expect(await empty.ids({ limit: 1 })).toEqual([]);
		for (const limit of [0, 1.5, 1001]) {
			await expect(empty.ids({ limit })).rejects.toThrow(InvalidRetrieval);
		}
	});
});
