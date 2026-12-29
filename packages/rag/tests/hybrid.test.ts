import { describe, expect, test } from "bun:test";
import {
	type Chunk,
	type Embedder,
	EmbedderMismatch,
	type Filter,
	hybridRetriever,
	InvalidRetrieval,
	InvalidVector,
	inMemoryVectorStore,
	type Reranker,
	type RetrievedHit,
	type VectorStore,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const chunk = (id: string, text: string, more: Partial<Chunk> = {}): Chunk => ({
	id,
	name: id,
	text,
	kind: "useCase",
	refs: [],
	...more,
});

const ids = (hits: readonly { id: string }[]) => hits.map((hit) => hit.id);

/** An embedder whose vectors are chosen by the test. */
function chosen(vectors: Record<string, number[]>): Embedder {
	return {
		name: "chosen",
		dimensions: 2,
		embed: async (texts) => texts.map((text) => vectors[text] ?? [0, 0]),
	};
}

/** A store holding the chunks, with the metadata given for each. */
async function indexed(
	embedder: Embedder,
	chunks: readonly Chunk[],
	metadataOf: (chunk: Chunk) => Chunk["metadata"] = () => ({}),
): Promise<VectorStore> {
	const store = inMemoryVectorStore();
	await store.claim({
		embedder: embedder.name,
		dimensions: embedder.dimensions,
	});
	const vectors = await embedder.embed(chunks.map((each) => each.text));
	await store.upsert(
		chunks.map((each, index) => ({
			id: each.id,
			vector: vectors[index] as number[],
			metadata: metadataOf(each) ?? {},
		})),
	);
	return store;
}

describe("hybridRetriever, lexical only", () => {
	const chunks = [
		chunk("a", "password password", { refs: ["b", "c", "missing", "a"] }),
		chunk("b", "hashing", { kind: "entity" }),
		chunk("c", "secrets", { refs: ["d"] }),
		chunk("d", "deeper"),
	];

	test("ranks by words, with the chunk, its metadata and the fused score (#395)", async () => {
		const [hit] = await hybridRetriever({ chunks }).retrieve("password");
		expect(hit).toEqual({
			id: "a",
			score: 1 / 61,
			metadata: { kind: "useCase", name: "a" },
			chunk: chunks[0] as Chunk,
			via: "match",
		});
	});

	test("gives 8 hits unless a limit says otherwise (#395)", async () => {
		const many = Array.from({ length: 20 }, (_, index) =>
			chunk(`c${index}`, "password"),
		);
		const retriever = hybridRetriever({ chunks: many });
		expect(await retriever.retrieve("password")).toHaveLength(8);
		expect(await retriever.retrieve("password", { limit: 12 })).toHaveLength(
			12,
		);
	});

	test("expand appends the refs of the hits, not the refs of those (#395)", async () => {
		const hits = await hybridRetriever({ chunks, expand: 1 }).retrieve(
			"password",
			{ limit: 2 },
		);
		expect(hits.map(({ id, via, score }) => [id, via, score])).toEqual([
			["a", "match", 1 / 61],
			["b", "ref", 0],
			["c", "ref", 0],
		]);
	});

	test("expand adds at most `limit` more (#395)", async () => {
		const hits = await hybridRetriever({ chunks, expand: 1 }).retrieve(
			"password",
			{ limit: 1 },
		);
		expect(ids(hits)).toEqual(["a", "b"]);
	});

	test("never brings a filtered out chunk back through refs (#395)", async () => {
		const hits = await hybridRetriever({ chunks, expand: 1 }).retrieve(
			"password",
			{ filter: { kind: "useCase" } },
		);
		expect(ids(hits)).toEqual(["a", "c"]);
	});

	test("does not repeat a ref that already matched (#395)", async () => {
		const hits = await hybridRetriever({ chunks, expand: 1 }).retrieve(
			"password hashing",
		);
		expect(ids(hits).filter((id) => id === "b")).toHaveLength(1);
		expect(hits.find((hit) => hit.id === "b")?.via).toBe("match");
	});

	test("refuses an empty query and a limit outside 1 to 1000 (#395)", async () => {
		const retriever = hybridRetriever({ chunks });
		for (const query of ["", "   "]) {
			await expect(retriever.retrieve(query)).rejects.toBeInstanceOf(
				InvalidRetrieval,
			);
		}
		for (const limit of [0, 1.5, 1001, Number.NaN]) {
			await expect(
				retriever.retrieve("password", { limit }),
			).rejects.toBeInstanceOf(InvalidRetrieval);
		}
	});

	test("refuses an embedder without a store, and a store without one (#395)", () => {
		expect(() => hybridRetriever({ chunks, embedder: fakeEmbedder() })).toThrow(
			InvalidRetrieval,
		);
		expect(() =>
			hybridRetriever({ chunks, store: inMemoryVectorStore() }),
		).toThrow(InvalidRetrieval);
	});
});

describe("hybridRetriever, lexical and vector", () => {
	// words put "word" before "both"; vectors put "near" before "both"
	const chunks = [
		chunk("word", "alpha alpha"),
		chunk("both", "alpha beta gamma delta"),
		chunk("near", "omega"),
		chunk("mid", "sigma"),
	];
	const embedder = chosen({
		alpha: [1, 0],
		omega: [1, 0],
		"alpha beta gamma delta": [1, 0.1],
		sigma: [1, 0.5],
		"alpha alpha": [0, 1],
	});

	test("fusion puts first what neither ranking puts first (#395)", async () => {
		const store = await indexed(embedder, chunks);
		const lexical = await hybridRetriever({ chunks }).retrieve("alpha");
		const vector = await store.search([1, 0], { limit: 4 });
		const fused = await hybridRetriever({ chunks, embedder, store }).retrieve(
			"alpha",
		);
		expect(ids(lexical)).toEqual(["word", "both"]);
		expect(ids(vector)).toEqual(["near", "both", "mid", "word"]);
		expect(ids(fused)).toEqual(["both", "word", "near", "mid"]);
		expect(fused[0]?.score).toBeCloseTo(2 / 62, 12);
	});

	test("cuts each ranking at 50, or 5 times the limit (#395)", async () => {
		const limits: number[] = [];
		const store = await indexed(embedder, chunks);
		const retriever = hybridRetriever({
			chunks,
			embedder,
			store: {
				...store,
				search: (vector, options) => {
					limits.push(options.limit);
					return store.search(vector, options);
				},
			},
		});
		await retriever.retrieve("alpha");
		await retriever.retrieve("alpha", { limit: 20 });
		await retriever.retrieve("alpha", { limit: 1000 });
		// the store takes no more than 1000
		expect(limits).toEqual([50, 100, 1000]);
	});

	test("drops the hits of the store that have no chunk (#395)", async () => {
		const store = await indexed(embedder, chunks);
		await store.upsert([{ id: "gone", vector: [1, 0], metadata: {} }]);
		const hits = await hybridRetriever({ chunks, embedder, store }).retrieve(
			"alpha",
		);
		expect(ids(hits)).toEqual(["both", "word", "near", "mid"]);
	});

	test("throws EmbedderMismatch for a store of another embedder (#395)", async () => {
		const store = await indexed(embedder, chunks);
		const retriever = hybridRetriever({
			chunks,
			embedder: fakeEmbedder({ dimensions: 2 }),
			store,
		});
		await expect(retriever.retrieve("alpha")).rejects.toBeInstanceOf(
			EmbedderMismatch,
		);
	});

	test("is lexical only while the store is unclaimed, and not after (#395)", async () => {
		const store = inMemoryVectorStore();
		let embedded = 0;
		const counting: Embedder = {
			...embedder,
			embed: (texts) => {
				embedded++;
				return embedder.embed(texts);
			},
		};
		const retriever = hybridRetriever({ chunks, embedder: counting, store });
		expect(ids(await retriever.retrieve("alpha"))).toEqual(["word", "both"]);
		expect(embedded).toBe(0);
		await store.claim({ embedder: "chosen", dimensions: 2 });
		await store.upsert([{ id: "near", vector: [1, 0], metadata: {} }]);
		expect(ids(await retriever.retrieve("alpha"))).toContain("near");
	});

	test("refuses an embedder that gives no vector (#395)", async () => {
		const store = await indexed(embedder, chunks);
		const retriever = hybridRetriever({
			chunks,
			embedder: { ...embedder, embed: async () => [] },
			store,
		});
		await expect(retriever.retrieve("alpha")).rejects.toBeInstanceOf(
			InvalidVector,
		);
	});

	const typed = [
		chunk("e", "omega", { kind: "entity", metadata: { area: "x" } }),
		chunk("u", "omega", { metadata: { area: "y" } }),
	];
	const filters: Filter[] = [{ kind: "entity" }, { name: "e" }, { area: "x" }];

	test("filters by chunk when the store's metadata lacks the key (#395)", async () => {
		const store = await indexed(embedder, typed);
		const retriever = hybridRetriever({ chunks: typed, embedder, store });
		for (const filter of filters) {
			// "alpha" is in no chunk: only the vector ranking answers
			expect(ids(await retriever.retrieve("alpha", { filter }))).toEqual(["e"]);
		}
	});

	test("lets the store filter first when it holds the key (#395)", async () => {
		const many = [
			...Array.from({ length: 1100 }, (_, index) =>
				chunk(`a${index}`, "omega"),
			),
			chunk("z", "sigma", { kind: "entity" }),
		];
		const store = await indexed(embedder, many, ({ kind }) => ({ kind }));
		const hits = await hybridRetriever({
			chunks: many,
			embedder,
			store,
		}).retrieve("alpha", { filter: { kind: "entity" } });
		expect(ids(hits)).toEqual(["z"]);
	});

	test("does not take the store's word over the chunk's (#395)", async () => {
		const store = await indexed(embedder, typed, () => ({ kind: "entity" }));
		const hits = await hybridRetriever({
			chunks: typed,
			embedder,
			store,
		}).retrieve("alpha", { filter: { kind: "entity" } });
		expect(ids(hits)).toEqual(["e"]);
	});

	test("gives the same order every time, ties by id (#395)", async () => {
		const tied = ["b", "a10", "a2", "B"].map((id) => chunk(id, "omega"));
		const store = await indexed(embedder, tied);
		const run = (list: readonly Chunk[]) =>
			hybridRetriever({ chunks: list, embedder, store }).retrieve("omega");
		const first = await run(tied);
		expect(ids(first)).toEqual(["B", "a10", "a2", "b"]);
		expect(await run(tied)).toEqual(first);
		expect(ids(await run([...tied].reverse()))).toEqual(ids(first));
	});
});

describe("hybridRetriever with a reranker", () => {
	const chunks = Array.from({ length: 4 }, (_, index) =>
		chunk(`c${index}`, "password"),
	);

	test("reorders the hits before the cut to the limit (#395)", async () => {
		const seen: [string, number][] = [];
		const reranker: Reranker = {
			rerank: async (query, hits) => {
				seen.push([query, hits.length]);
				return [...hits].reverse();
			},
		};
		const hits = await hybridRetriever({ chunks, reranker }).retrieve(
			"password",
			{ limit: 2 },
		);
		expect(seen).toEqual([["password", 4]]);
		expect(ids(hits)).toEqual(["c3", "c2"]);
	});

	test("ignores an invented or repeated id, and what was changed (#395)", async () => {
		const reranker: Reranker = {
			rerank: async (_, hits) => {
				const first = hits[0] as RetrievedHit;
				first.score = 99;
				return [{ ...first, id: "invented" }, hits[1], first, first].map(
					(hit) => hit as RetrievedHit,
				);
			},
		};
		const hits = await hybridRetriever({ chunks, reranker }).retrieve(
			"password",
		);
		expect(hits.map(({ id, score }) => [id, score])).toEqual([
			["c1", 1 / 62],
			["c0", 1 / 61],
		]);
	});

	test("may drop every hit (#395)", async () => {
		const reranker: Reranker = { rerank: async () => [] };
		expect(
			await hybridRetriever({ chunks, reranker }).retrieve("password"),
		).toEqual([]);
	});

	test("is not called with no hit (#395)", async () => {
		const reranker: Reranker = {
			rerank: async () => {
				throw new Error("called");
			},
		};
		expect(
			await hybridRetriever({ chunks, reranker }).retrieve("nothing"),
		).toEqual([]);
	});
});

describe("hybridRetriever and the port (#398)", () => {
	test("embeds what is asked as a query (#398)", async () => {
		const chunks = [chunk("a", "a password")];
		const embedder = fakeEmbedder();
		const store = await indexed(embedder, chunks);
		embedder.calls.length = 0;
		await hybridRetriever({ embedder, store, chunks }).retrieve("password");
		expect(embedder.calls).toEqual([{ texts: ["password"], as: "query" }]);
	});
});
