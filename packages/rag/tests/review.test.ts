import { describe, expect, test } from "bun:test";
import {
	type Chunk,
	type Embedder,
	type Hit,
	hybridRetriever,
	inMemoryVectorStore,
	type VectorStore,
} from "@afora/rag/experimental";
import { tokenize } from "../src/tokens";

const chunk = (id: string, more: Partial<Chunk> = {}): Chunk => ({
	id,
	name: id,
	text: "omega",
	kind: "useCase",
	refs: [],
	...more,
});

const ids = (hits: readonly { id: string }[]) => hits.map((hit) => hit.id);

const embedder: Embedder = {
	name: "east",
	dimensions: 2,
	embed: async (texts) => texts.map(() => [1, 0]),
};

async function storeOf(
	rows: readonly [string, number[], Record<string, string>?][],
): Promise<VectorStore> {
	const store = inMemoryVectorStore();
	await store.claim({ embedder: "east", dimensions: 2 });
	await store.upsert(
		rows.map(([id, vector, metadata = {}]) => ({ id, vector, metadata })),
	);
	return store;
}

const old = (count: number, metadata?: Record<string, string>) =>
	Array.from(
		{ length: count },
		(_, at): [string, number[], Record<string, string>?] => [
			`old${at}`,
			[1, 0],
			metadata,
		],
	);

describe("hits dropped from the store's answer", () => {
	// "query" is in no chunk: only the vector ranking answers
	test("do not hide a chunk behind rows with no chunk (#395)", async () => {
		const live = chunk("live", { metadata: { t: "a" } });
		const store = await storeOf([...old(60), ["live", [1, 1]]]);
		const retriever = hybridRetriever({ chunks: [live], embedder, store });
		expect(ids(await retriever.retrieve("query"))).toEqual(["live"]);
		expect(
			ids(await retriever.retrieve("query", { filter: { t: "a" } })),
		).toEqual(["live"]);
	});

	test("do not hide a chunk behind stale metadata (#395)", async () => {
		const chunks = Array.from({ length: 61 }, (_, at) =>
			chunk(`c${String(at).padStart(2, "0")}`, {
				metadata: { t: at < 50 ? "b" : "a" },
			}),
		);
		const store = await storeOf(
			chunks.map(({ id }): [string, number[], Record<string, string>] => [
				id,
				[1, 0],
				{ t: "a" },
			]),
		);
		const hits = await hybridRetriever({ chunks, embedder, store }).retrieve(
			"query",
			{ filter: { t: "a" } },
		);
		// 11 chunks pass, 8 is the default limit
		expect(hits).toHaveLength(8);
	});
});

describe("the order of a store's hits", () => {
	test("is by score, whatever order the store gives, filtered or not (#395)", async () => {
		const chunks = [chunk("far"), chunk("near")];
		const given: Hit[] = [
			{ id: "far", score: 0.1, metadata: {} },
			{ id: "near", score: 0.9, metadata: {} },
		];
		const store: VectorStore = {
			...(await storeOf([])),
			search: async () => given,
		};
		const retriever = hybridRetriever({ chunks, embedder, store });
		for (const filter of [undefined, { kind: "useCase" }]) {
			expect(ids(await retriever.retrieve("query", { filter }))).toEqual([
				"near",
				"far",
			]);
		}
	});
});

describe("a chunk the reranker dropped", () => {
	test("does not come back as a ref (#395)", async () => {
		const chunks = [
			chunk("a", { text: "alpha", refs: ["b"] }),
			chunk("b", { text: "alpha" }),
		];
		const hits = await hybridRetriever({
			chunks,
			expand: 1,
			reranker: {
				rerank: async (_, found) => found.filter((hit) => hit.id !== "b"),
			},
		}).retrieve("alpha");
		expect(ids(hits)).toEqual(["a"]);
	});
});

describe("tokenize on hostile text", () => {
	test("keeps at most 30 combining marks of a run (#395)", () => {
		const [token] = tokenize(`क${"\u093f".repeat(1000)}`);
		expect(token).toHaveLength(31);
		expect(tokenize(`a${"\u0301\u0316".repeat(80_000)}`)).toEqual(["a"]);
	});

	test("takes a compound word of a million parts (#395)", () => {
		expect(tokenize("a_".repeat(1e6))).toHaveLength(1e6 + 1);
	});
});

describe("very large numbers", () => {
	test("keep their direction (#395)", async () => {
		const store = await storeOf([["a", [1.5e308, 1.5e308]]]);
		const [hit] = await store.search([1, 1], { limit: 1 });
		expect(hit?.score).toBeCloseTo(1, 10);
	});
});
