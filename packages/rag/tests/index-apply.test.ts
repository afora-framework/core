import { describe, expect, test } from "bun:test";
import {
	applyIndex,
	type Chunk,
	type ChunkIndex,
	type Embedder,
	EmbedderMismatch,
	ForeignVectorStore,
	InvalidVector,
	inMemoryVectorStore,
	planIndex,
	type VectorStore,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const chunk = (id: string, text = `text of ${id}`): Chunk => ({
	id,
	kind: "entity",
	name: id,
	text,
	refs: [],
});
const many = (count: number) =>
	Array.from({ length: count }, (_, at) =>
		chunk(`c${String(at).padStart(3, "0")}`),
	);

/** The fake embedder, counting the texts of each call. */
function counting(name = "fake", failOn = 0) {
	const fake = fakeEmbedder();
	const calls: number[] = [];
	const embedder: Embedder = {
		name,
		dimensions: fake.dimensions,
		embed: async (texts) => {
			calls.push(texts.length);
			if (calls.length === failOn) throw new Error("the model is down");
			return fake.embed(texts);
		},
	};
	return { embedder, calls };
}

/** The index a run over `chunks` leaves, without a store. */
async function built(chunks: Chunk[]) {
	const held: { index?: ChunkIndex } = {};
	await run(chunks, held, counting().embedder);
	return held.index;
}

/** One run over `chunks`, keeping the index in `held`. */
async function run(
	chunks: Chunk[],
	held: { index?: ChunkIndex },
	embedder?: Embedder,
	store?: VectorStore,
	force = false,
) {
	const plan = await planIndex({
		chunks,
		index: held.index,
		embedder,
		force,
		external: store !== undefined,
	});
	await applyIndex(plan, {
		embedder,
		store,
		save: async (index) => {
			held.index = structuredClone(index);
		},
	});
	return plan;
}

const searched = async (store: VectorStore, embedder: Embedder) => {
	const [vector] = await embedder.embed(["text"]);
	const hits = await store.search(vector as number[], { limit: 1000 });
	return hits.map((hit) => hit.id).sort();
};

describe("applyIndex", () => {
	test("embeds in batches of 64, and nothing the next time (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const { embedder, calls } = counting();
		await run(many(150), held, embedder);
		expect(calls).toEqual([64, 64, 22]);
		expect(held.index?.chunks).toHaveLength(150);
		expect(held.index?.embedder).toBe("fake");
		await run(many(150), held, embedder);
		expect(calls).toHaveLength(3);
	});

	test("embeds only the chunk that changed (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const { embedder, calls } = counting();
		await run(many(5), held, embedder);
		const changed = many(5).map((c, at) => (at === 2 ? chunk(c.id, "new") : c));
		await run(changed, held, embedder);
		expect(calls).toEqual([5, 1]);
		expect(held.index?.chunks.map((entry) => entry.chunk.text)).toContain(
			"new",
		);
	});

	test("keeps what was done when a batch fails (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const failing = counting("fake", 2);
		await expect(run(many(150), held, failing.embedder)).rejects.toThrow(
			"the model is down",
		);
		expect(held.index?.chunks).toHaveLength(64);
		const after = counting();
		await run(many(150), held, after.embedder);
		expect(after.calls).toEqual([64, 22]);
	});

	test("keeps the chunk it had of one whose batch failed (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		await run(many(3), held, counting().embedder);
		const changed = many(3).map((c) => chunk(c.id, "new"));
		const failing = counting("fake", 1);
		await expect(run(changed, held, failing.embedder)).rejects.toThrow();
		expect(held.index?.chunks).toHaveLength(3);
		const after = counting();
		await run(changed, held, after.embedder);
		expect(after.calls).toEqual([3]);
	});

	test("leaves the old index when a rebuild fails at once (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		await run(many(3), held, counting().embedder);
		const old = held.index;
		const failing = counting("other", 1);
		await expect(run(many(3), held, failing.embedder)).rejects.toThrow();
		expect(held.index).toEqual(old);
	});

	test("is an index without vectors with no embedder (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		await run(many(3), held);
		expect(held.index?.embedder).toBeUndefined();
		expect(held.index?.chunks.some((entry) => entry.vector)).toBe(false);
		expect((await run(many(3), held)).embed).toEqual([]);
	});

	test("writes the vectors to a store of its own, not to the file (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const store = inMemoryVectorStore();
		const { embedder } = counting();
		await run(many(3), held, embedder, store);
		expect(held.index?.chunks.some((entry) => entry.vector)).toBe(false);
		expect(held.index?.chunks.every((entry) => entry.hash)).toBe(true);
		expect(await searched(store, embedder)).toEqual(["c000", "c001", "c002"]);
		await run(many(2), held, embedder, store);
		expect(await searched(store, embedder)).toEqual(["c000", "c001"]);
	});

	test("never clears by itself a store of another embedder (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const store = inMemoryVectorStore();
		const { embedder } = counting();
		await run(many(3), held, embedder, store);
		const before = held.index;
		const other = counting("other");
		const refused = run(many(2), held, other.embedder, store);
		await expect(refused).rejects.toThrow(EmbedderMismatch);
		// both identities are named
		await expect(refused).rejects.toThrow(/"fake".*"other"/);
		expect(other.calls).toEqual([]);
		expect(held.index).toEqual(before);
		expect(await searched(store, embedder)).toHaveLength(3);

		await run(many(2), held, other.embedder, store, true);
		expect((await store.identity())?.embedder).toBe("other");
		expect(await searched(store, other.embedder)).toEqual(["c000", "c001"]);
	});

	test("refuses a store with ids the index did not write, until forced (#400)", async () => {
		const { embedder, calls } = counting();
		const store = inMemoryVectorStore();
		await store.claim({ embedder: "fake", dimensions: embedder.dimensions });
		const [vector] = await fakeEmbedder().embed(["x"]);
		await store.upsert([
			{ id: "theirs", vector: vector as number[], metadata: {} },
		]);
		for (const held of [{}, { index: await built(many(2)) }]) {
			const refused = run(many(2), held, embedder, store);
			await expect(refused).rejects.toThrow(ForeignVectorStore);
			await expect(refused).rejects.toThrow("theirs");
		}
		expect(calls).toEqual([]);
		expect(await searched(store, embedder)).toEqual(["theirs"]);
		await run(many(2), {}, embedder, store, true);
		expect(await searched(store, embedder)).toEqual(["c000", "c001"]);
	});

	test("knows the ids it wrote when it died before saving a batch (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const store = inMemoryVectorStore();
		const { embedder } = counting();
		let upserts = 0;
		const dying: VectorStore = {
			...store,
			upsert: async (items) => {
				await store.upsert(items);
				if (++upserts === 2) throw new Error("killed");
			},
		};
		await expect(run(many(70), held, embedder, dying)).rejects.toThrow(
			"killed",
		);
		const after = counting();
		await run(many(70), held, after.embedder, store);
		expect(after.calls).toEqual([6]);
	});

	test("does not take a store for full when a forced rebuild fails (#400)", async () => {
		const held: { index?: ChunkIndex } = {};
		const store = inMemoryVectorStore();
		await run(many(3), held, counting().embedder, store);
		const failing = counting("fake", 1);
		await expect(
			run(many(3), held, failing.embedder, store, true),
		).rejects.toThrow();
		const after = counting();
		await run(many(3), held, after.embedder, store);
		expect(after.calls).toEqual([3]);
	});

	test("refuses vectors that are not of the embedder (#400)", async () => {
		const bad: Embedder = {
			name: "bad",
			dimensions: 3,
			embed: async (texts) => texts.map(() => [1, 2]),
		};
		await expect(run(many(2), {}, bad)).rejects.toThrow(InvalidVector);
		const short: Embedder = { ...bad, embed: async () => [] };
		await expect(run(many(2), {}, short)).rejects.toThrow(InvalidVector);
	});
});
