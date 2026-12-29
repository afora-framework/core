import { describe, expect, test } from "bun:test";
import {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
	inMemoryVectorStore,
	type Metadata,
	type VectorStore,
} from "@afora/rag/experimental";
import { matchesFilter } from "../src/filter";

const identity = { embedder: "fake", dimensions: 2 };

async function claimed(): Promise<VectorStore> {
	const store = inMemoryVectorStore();
	await store.claim(identity);
	return store;
}

const item = (id: string, vector: number[], metadata: Metadata = {}) => ({
	id,
	vector,
	metadata,
});

const ids = (hits: readonly { id: string }[]) => hits.map((hit) => hit.id);

describe("inMemoryVectorStore", () => {
	test("has no identity until it is claimed, and keeps the first one (#395)", async () => {
		const store = inMemoryVectorStore();
		expect(await store.identity()).toBeUndefined();
		await store.claim(identity);
		await store.claim({ ...identity });
		expect(await store.identity()).toEqual(identity);
	});

	test("refuses another embedder or other dimensions (#395)", async () => {
		const store = await claimed();
		for (const other of [
			{ embedder: "other", dimensions: 2 },
			{ embedder: "fake", dimensions: 3 },
		]) {
			await expect(store.claim(other)).rejects.toBeInstanceOf(EmbedderMismatch);
		}
		expect(await store.identity()).toEqual(identity);
	});

	test("copies the identity it is given and gives (#395)", async () => {
		const store = inMemoryVectorStore();
		const given = { ...identity };
		await store.claim(given);
		given.embedder = "changed";
		const read = await store.identity();
		if (read) read.dimensions = 9;
		expect(await store.identity()).toEqual(identity);
	});

	test("clear forgets the items and the identity (#395)", async () => {
		const store = await claimed();
		await store.upsert([item("a", [1, 0])]);
		await store.clear();
		expect(await store.identity()).toBeUndefined();
		expect(await store.search([1, 0], { limit: 1 })).toEqual([]);
		await store.claim({ embedder: "other", dimensions: 3 });
		expect(await store.search([1, 0, 0], { limit: 1 })).toEqual([]);
	});

	test("refuses an upsert and answers [] to a search before any claim (#395)", async () => {
		const store = inMemoryVectorStore();
		expect(await store.search([1, 0], { limit: 1 })).toEqual([]);
		await expect(store.upsert([item("a", [1, 0])])).rejects.toThrow(
			"Invalid vector: the index has no identity yet: call claim before upsert",
		);
	});

	test("scores by cosine, a zero vector scoring 0 (#395)", async () => {
		const store = await claimed();
		await store.upsert([
			item("same", [5, 0]),
			item("across", [0, 3]),
			item("opposite", [-2, 0]),
			item("zero", [0, 0]),
		]);
		const hits = await store.search([2, 0], { limit: 4 });
		expect(ids(hits)).toEqual(["same", "across", "zero", "opposite"]);
		expect(hits.map((hit) => hit.score)).toEqual([1, 0, 0, -1]);
		const none = await store.search([0, 0], { limit: 4 });
		expect(none.map((hit) => hit.score)).toEqual([0, 0, 0, 0]);
	});

	test("scores very large numbers without overflow (#395)", async () => {
		const store = await claimed();
		await store.upsert([item("a", [1e200, 1e200])]);
		const [hit] = await store.search([1e200, 1e200], { limit: 1 });
		expect(hit?.score).toBeCloseTo(1, 10);
	});

	test("orders equal scores by id, whatever the order of the upserts (#395)", async () => {
		const store = await claimed();
		await store.upsert([item("b", [1, 0]), item("a10", [1, 0])]);
		await store.upsert([item("a2", [1, 0]), item("B", [1, 0])]);
		expect(ids(await store.search([1, 0], { limit: 10 }))).toEqual([
			"B",
			"a10",
			"a2",
			"b",
		]);
	});

	test("an upsert replaces the item of the same id (#395)", async () => {
		const store = await claimed();
		await store.upsert([item("a", [1, 0], { kind: "old" })]);
		await store.upsert([item("a", [0, 1], { kind: "new" })]);
		expect(await store.search([0, 1], { limit: 10 })).toEqual([
			{ id: "a", score: 1, metadata: { kind: "new" } },
		]);
	});

	test("copies what it is given and what it gives (#395)", async () => {
		const store = await claimed();
		const vector = [1, 0];
		const tags = ["x"];
		const metadata: Record<string, string | string[]> = { tags };
		await store.upsert([item("a", vector, metadata)]);
		vector[0] = 0;
		tags.push("y");
		metadata.kind = "late";
		const [first] = await store.search([1, 0], { limit: 1 });
		expect(first).toEqual({ id: "a", score: 1, metadata: { tags: ["x"] } });
		(first?.metadata.tags as string[] | undefined)?.push("z");
		const [second] = await store.search([1, 0], { limit: 1 });
		expect(second?.metadata).toEqual({ tags: ["x"] });
	});

	test("remove takes the ids out and ignores the unknown ones (#395)", async () => {
		const store = await claimed();
		await store.upsert([item("a", [1, 0]), item("b", [1, 0])]);
		await store.remove(["a", "nothing"]);
		expect(ids(await store.search([1, 0], { limit: 10 }))).toEqual(["b"]);
		expect(await store.identity()).toEqual(identity);
	});

	test("filters before the limit (#395)", async () => {
		const store = await claimed();
		await store.upsert(
			Array.from({ length: 100 }, (_, index) =>
				item(`near-${index}`, [1, 0], { kind: "hidden" }),
			),
		);
		await store.upsert(
			["far-1", "far-2", "far-3"].map((id) =>
				item(id, [0, 1], { kind: "allowed" }),
			),
		);
		const hits = await store.search([1, 0], {
			limit: 3,
			filter: { kind: "allowed" },
		});
		expect(ids(hits)).toEqual(["far-1", "far-2", "far-3"]);
	});

	test("takes a limit that is an integer from 1 to 1000 (#395)", async () => {
		const store = await claimed();
		for (const limit of [1, 1000]) {
			expect(await store.search([1, 0], { limit })).toEqual([]);
		}
		for (const limit of [0, -1, 1.5, 1001, Number.NaN, Infinity]) {
			await expect(store.search([1, 0], { limit })).rejects.toBeInstanceOf(
				InvalidRetrieval,
			);
		}
	});

	test("refuses a vector of the wrong length or with a number that is not finite (#395)", async () => {
		const store = await claimed();
		for (const vector of [
			[1],
			[1, 0, 0],
			[Number.NaN, 0],
			[Infinity, 0],
			new Array<number>(2),
		]) {
			await expect(store.search(vector, { limit: 1 })).rejects.toBeInstanceOf(
				InvalidVector,
			);
			await expect(store.upsert([item("a", vector)])).rejects.toBeInstanceOf(
				InvalidVector,
			);
		}
	});

	test("writes nothing of an upsert with a bad vector (#395)", async () => {
		const store = await claimed();
		await expect(
			store.upsert([item("good", [1, 0]), item("bad", [1])]),
		).rejects.toBeInstanceOf(InvalidVector);
		expect(await store.search([1, 0], { limit: 10 })).toEqual([]);
	});
});

describe("matchesFilter", () => {
	test("needs every key to be equal, of the same type (#395)", () => {
		const metadata = { kind: "entity", line: 2, open: false };
		expect(matchesFilter(metadata, undefined)).toBe(true);
		expect(matchesFilter(metadata, {})).toBe(true);
		expect(matchesFilter(metadata, { kind: "entity", open: false })).toBe(true);
		expect(matchesFilter(metadata, { kind: "entity", open: true })).toBe(false);
		expect(matchesFilter(metadata, { line: "2" })).toBe(false);
	});

	test("matches nothing on a missing key (#395)", () => {
		expect(matchesFilter({}, { kind: "entity" })).toBe(false);
		expect(matchesFilter({}, { toString: "x" })).toBe(false);
	});

	test("matches a list that contains the value (#395)", () => {
		expect(matchesFilter({ tags: ["a", "b"] }, { tags: "b" })).toBe(true);
		expect(matchesFilter({ tags: ["a", "b"] }, { tags: "c" })).toBe(false);
		expect(matchesFilter({ tags: [] }, { tags: "a" })).toBe(false);
	});
});
