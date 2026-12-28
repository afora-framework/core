import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type Filter,
	inMemoryVectorStore,
	type Metadata,
	type VectorStore,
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

describe("sqliteVectorStore (#398)", () => {
	test("keeps what it wrote when the file is opened again (#398)", async () => {
		const path = file();
		const first = sqliteVectorStore({ path });
		await first.claim(IDENTITY);
		await first.upsert([
			{ id: "a", vector: [1, 0, 0], metadata: { kind: "entity" } },
		]);
		first.close();

		const second = sqliteVectorStore({ path });
		expect(await second.identity()).toEqual(IDENTITY);
		expect(await second.search([1, 0, 0], { limit: 1 })).toEqual([
			{ id: "a", score: 1, metadata: { kind: "entity" } },
		]);
		second.close();
	});

	test("keeps the tables of two names apart in one file (#398)", async () => {
		const path = file();
		const one = sqliteVectorStore({ path, table: "one" });
		const two = sqliteVectorStore({ path, table: "two" });
		await one.claim(IDENTITY);
		await one.upsert([{ id: "a", vector: [1, 0, 0], metadata: {} }]);
		expect(await two.identity()).toBe(undefined);
		expect(await two.search([1, 0, 0], { limit: 1 })).toEqual([]);
	});

	test("refuses a table name that is not a plain identifier (#398)", () => {
		for (const table of [
			"",
			"1a",
			"a-b",
			'a" ; drop table x; --',
			"a b",
			"sqlite_x",
			"a".repeat(64),
		]) {
			expect(() => sqliteVectorStore({ path: file(), table })).toThrow(
				InvalidVectorStore,
			);
		}
	});

	test("refuses an empty path (#398)", () => {
		expect(() => sqliteVectorStore({ path: "" })).toThrow(InvalidVectorStore);
	});

	// the same data and the same filters in both stores must give the same ids
	test("gives a filter the meaning of the memory store (#398)", async () => {
		const items: Metadata[] = [
			{ a: "x" },
			{ a: ["x", "y"] },
			{ a: [] },
			{ a: 1 },
			{ a: "1" },
			{ a: true },
			{ a: "true" },
			{ a: 0 },
			{ a: false },
			{ a: 1.5 },
			{ a: -0 },
			{ a: "" },
			{ a: "null" },
			{ a: "q\"'\\%_" },
			{ a: "x\u0000y" },
			{ 'k"; --': "x", "": "x", $: "x", "a.b": "x" },
			{ b: "x" },
			{},
		];
		const filters: Filter[] = [
			{ a: "x" },
			{ a: "y" },
			{ a: 1 },
			{ a: "1" },
			{ a: true },
			{ a: "true" },
			{ a: 0 },
			{ a: false },
			{ a: 1.5 },
			{ a: "" },
			{ a: "null" },
			{ a: "q\"'\\%_" },
			{ a: "x\u0000y" },
			{ a: "x\u0000z" },
			{ a: "x" },
			{ 'k"; --': "x" },
			{ "": "x" },
			{ $: "x" },
			{ "a.b": "x" },
			{ a: "x", b: "x" },
			{ missing: "x" },
			{},
			{ a: Number.NaN },
			{ a: null as unknown as string },
			{ a: ["x"] as unknown as string },
		];
		const stores: VectorStore[] = [
			inMemoryVectorStore(),
			sqliteVectorStore({ path: file() }),
		];
		const answers = [];
		for (const store of stores) {
			await store.claim(IDENTITY);
			await store.upsert(
				items.map((metadata, at) => ({
					id: `i${String(at).padStart(2, "0")}`,
					vector: [1, 0, 0],
					metadata,
				})),
			);
			const found = [];
			for (const filter of filters) {
				const hits = await store.search([1, 0, 0], { limit: 100, filter });
				found.push(hits.map((hit) => hit.id));
			}
			answers.push(found);
		}
		expect(answers[1]).toEqual(answers[0] as string[][]);
	});

	test("never gives fewer than the limit when enough rows pass the filter (#398)", async () => {
		const store = sqliteVectorStore({ path: file() });
		await store.claim(IDENTITY);
		await store.upsert(
			Array.from({ length: 3000 }, (_, at) => ({
				id: `n${at}`,
				vector: [1, at / 100_000, 0],
				metadata: { group: at % 100 === 0 ? "rare" : "common" },
			})),
		);
		const hits = await store.search([0, 0, 1], {
			limit: 30,
			filter: { group: "rare" },
		});
		expect(hits).toHaveLength(30);
	});

	test("scores a zero vector 0 and takes very large numbers (#398)", async () => {
		const store = sqliteVectorStore({ path: file() });
		await store.claim(IDENTITY);
		await store.upsert([
			{ id: "zero", vector: [0, 0, 0], metadata: {} },
			{ id: "large", vector: [1e300, 0, 0], metadata: {} },
		]);
		const hits = await store.search([1e-300, 0, 0], { limit: 2 });
		expect(hits.map(({ id, score }) => [id, score])).toEqual([
			["large", 1],
			["zero", 0],
		]);
		const flat = await store.search([0, 0, 0], { limit: 2 });
		expect(flat.map((hit) => hit.score)).toEqual([0, 0]);
	});

	test("refuses metadata that JSON does not keep, and writes none of the batch (#398)", async () => {
		const store = sqliteVectorStore({ path: file() });
		await store.claim(IDENTITY);
		for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
			await expect(
				store.upsert([
					{ id: "a", vector: [1, 0, 0], metadata: {} },
					{ id: "b", vector: [1, 0, 0], metadata: { value } },
				]),
			).rejects.toThrow(InvalidVectorStore);
		}
		expect(await store.search([1, 0, 0], { limit: 2 })).toEqual([]);
	});

	test("says that the folder of the file is missing (#398)", async () => {
		const store = sqliteVectorStore({
			path: join(temporaryFolder(), "none", "vectors.db"),
		});
		await expect(store.identity()).rejects.toThrow(VectorStoreUnavailable);
	});

	test("opens again after close (#398)", async () => {
		const store = sqliteVectorStore({ path: file() });
		await store.claim(IDENTITY);
		store.close();
		store.close();
		expect(await store.identity()).toEqual(IDENTITY);
	});
});
