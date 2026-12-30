/** What the review of #911 found, one test each. */
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import {
	type Filter,
	inMemoryVectorStore,
	type Metadata,
} from "@afora/rag/experimental";
import {
	InvalidVectorStore,
	sqliteVectorStore,
	VectorStoreUnavailable,
} from "@afora/vector-sqlite";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

const IDENTITY = { embedder: "test", dimensions: 3 };
const file = () => join(temporaryFolder(), "vectors.db");
const item = (id: string, metadata: Metadata = {}) => ({
	id,
	vector: [1, 0, 0],
	metadata,
});

describe("two stores of one file (#398)", () => {
	test("share no table, whatever their names (#398)", async () => {
		for (const [one, two] of [
			["docs", "docs_tags"],
			["docs_tags", "docs"],
			["docs", "docs_identity"],
			["docs", "docs_tags_id"],
		] as const) {
			const path = file();
			const first = sqliteVectorStore({ path, table: one });
			const second = sqliteVectorStore({ path, table: two });
			await first.claim(IDENTITY);
			await first.upsert([item("kept", { a: "x" })]);
			await second.claim(IDENTITY);
			await second.upsert([item("other")]);
			await second.clear();
			expect(await first.ids({ filter: { a: "x" }, limit: 10 })).toEqual([
				"kept",
			]);
		}
	});

	test("refuses a name SQLite would take for another, by its case (#398)", () => {
		for (const table of ["Docs", "DOCS"]) {
			expect(() => sqliteVectorStore({ path: file(), table })).toThrow(
				InvalidVectorStore,
			);
		}
	});

	test("refuses a table it did not make, and leaves it as it was (#398)", async () => {
		const path = file();
		const own = new Database(path);
		own.exec("CREATE TABLE docs (id TEXT); INSERT INTO docs VALUES ('mine')");
		const store = sqliteVectorStore({ path, table: "docs" });
		await expect(store.clear()).rejects.toThrow(VectorStoreUnavailable);
		expect(own.query("SELECT id FROM docs").all()).toEqual([{ id: "mine" }]);
		own.close();
	});
});

/** Holds the lock of writing of a file, as another process would. */
const locked = (path: string) => {
	const writer = new Database(path);
	writer.exec("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE");
	return () => {
		writer.exec("ROLLBACK");
		writer.close();
	};
};

describe("a file another process writes (#398)", () => {
	test("is opened and searched without waiting for the writer (#398)", async () => {
		const path = file();
		const first = sqliteVectorStore({ path });
		await first.claim(IDENTITY);
		await first.upsert([item("a")]);
		const release = locked(path);
		try {
			const reader = sqliteVectorStore({ path });
			const hits = await reader.search([1, 0, 0], { limit: 1 });
			expect(hits.map((hit) => hit.id)).toEqual(["a"]);
			reader.close();
		} finally {
			release();
		}
	}, 30_000);

	test("says that it is busy, on a first call and on a write (#398)", async () => {
		const made = file();
		const writer = sqliteVectorStore({ path: made });
		await writer.claim(IDENTITY);
		for (const path of [file(), made]) {
			const release = locked(path);
			try {
				const store = sqliteVectorStore({ path });
				const error = await store.upsert([item("a")]).then(
					() => undefined,
					(thrown: Error) => thrown,
				);
				expect(error).toBeInstanceOf(VectorStoreUnavailable);
				expect(error?.message).toContain("is busy");
				expect(error?.message).not.toContain("not a database");
			} finally {
				release();
			}
		}
	}, 60_000);
});

describe("ids and filters as the memory store has them (#398)", () => {
	const odd = ["\ud800", "\udc00", "a", "a\u0000b", "\uffff", "😀", "é"];

	test("keeps any string as an id, in the order of the memory store (#398)", async () => {
		const stores = [
			inMemoryVectorStore(),
			sqliteVectorStore({ path: file() }),
		] as const;
		const found = [];
		for (const store of stores) {
			await store.claim(IDENTITY);
			await store.upsert(odd.map((id) => item(id)));
			const hits = await store.search([1, 0, 0], { limit: 10 });
			found.push(hits.map((hit) => hit.id));
		}
		expect(found[1]).toEqual(found[0] as string[]);
		const sqlite = stores[1];
		const paged: string[] = [];
		for (;;) {
			const page = await sqlite.ids({ after: paged.at(-1), limit: 1 });
			if (!page[0]) break;
			paged.push(page[0]);
		}
		expect(paged).toEqual([...odd].sort());
		await sqlite.remove(["\ud800"]);
		expect(await sqlite.ids({ limit: 10 })).toHaveLength(odd.length - 1);
	});

	test("takes a filter of 1,200 keys (#398)", async () => {
		const filter: Filter = Object.fromEntries(
			Array.from({ length: 1200 }, (_, at) => [`k${at}`, at]),
		);
		const store = sqliteVectorStore({ path: file() });
		await store.claim(IDENTITY);
		await store.upsert([
			item("all", filter as Metadata),
			item("short", { ...filter, k7: -1 } as Metadata),
		]);
		const hits = await store.search([1, 0, 0], { limit: 10, filter });
		expect(hits.map((hit) => hit.id)).toEqual(["all"]);
		expect(await store.ids({ filter, limit: 10 })).toEqual(["all"]);
	});
});

test("close() while the file is opening closes it too (#398)", async () => {
	const closed = spyOn(Database.prototype, "close");
	try {
		const store = sqliteVectorStore({ path: file() });
		const call = store.identity();
		store.close();
		await call;
		await Bun.sleep(0);
		expect(closed).toHaveBeenCalledTimes(1);
	} finally {
		closed.mockRestore();
	}
});
