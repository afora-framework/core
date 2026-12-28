import { describe, expect, test } from "bun:test";
import {
	type Chunk,
	type ChunkIndex,
	planIndex,
	VectorStoreRequired,
} from "@afora/rag/experimental";

const chunk = (id: string, text = id): Chunk => ({
	id,
	kind: "entity",
	name: id,
	text,
	refs: [],
});
const embedder = { name: "m", dimensions: 3 };
const chunks = [chunk("a"), chunk("b"), chunk("c")];

/** The index a run over `of` leaves. */
const indexOf = async (of = chunks, by = embedder): Promise<ChunkIndex> => {
	const plan = await planIndex({ chunks: of, embedder: by });
	return {
		format: 1,
		embedder: by.name,
		dimensions: by.dimensions,
		chunks: plan.embed.map((entry) => ({ ...entry, vector: [1, 0, 0] })),
	};
};

const ids = (entries: readonly { id: string }[]) => entries.map(({ id }) => id);

describe("planIndex", () => {
	test("embeds everything the first time, and says it is new (#400)", async () => {
		const plan = await planIndex({ chunks, embedder });
		expect([ids(plan.embed), plan.keep, plan.remove, plan.reason]).toEqual([
			["a", "b", "c"],
			[],
			[],
			"new",
		]);
		expect(plan.embed[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
	});

	test("embeds nothing when nothing changed (#400)", async () => {
		const plan = await planIndex({
			chunks,
			embedder,
			index: await indexOf(),
		});
		expect(plan.embed).toEqual([]);
		expect(ids(plan.keep)).toEqual(["a", "b", "c"]);
		expect(plan.reason).toBeUndefined();
	});

	test("embeds only the changed and the new, and removes what is gone (#400)", async () => {
		const plan = await planIndex({
			chunks: [chunk("a"), chunk("b", "other"), chunk("d")],
			embedder,
			index: await indexOf(),
		});
		expect([ids(plan.embed), ids(plan.keep), plan.remove]).toEqual([
			["b", "d"],
			["a"],
			["c"],
		]);
	});

	test("takes what changed beside the text without embedding (#400)", async () => {
		const plan = await planIndex({
			chunks: [{ ...chunk("a"), refs: ["b"] }],
			embedder,
			index: await indexOf([chunk("a")]),
		});
		expect(plan.embed).toEqual([]);
		expect(plan.keep[0]?.chunk.refs).toEqual(["b"]);
		expect(plan.keep[0]?.vector).toEqual([1, 0, 0]);
	});

	test("embeds everything with another embedder or dimension, and says so (#400)", async () => {
		const index = await indexOf();
		for (const other of [
			{ name: "n", dimensions: 3 },
			{ name: "m", dimensions: 4 },
			undefined,
		]) {
			const plan = await planIndex({ chunks, index, embedder: other });
			expect(plan.reason).toBe("embedder");
			expect(plan.keep).toEqual([]);
			expect(plan.embed).toHaveLength(3);
		}
	});

	test("embeds everything when forced (#400)", async () => {
		const plan = await planIndex({
			chunks,
			embedder,
			index: await indexOf(),
			force: true,
		});
		expect([plan.reason, plan.embed.length]).toEqual(["forced", 3]);
	});

	test("embeds a chunk whose vector is nowhere (#400)", async () => {
		const index = await indexOf();
		for (const entry of index.chunks) delete entry.vector;
		const inFile = await planIndex({ chunks, embedder, index });
		expect(inFile.embed).toHaveLength(3);
		// a store of its own holds them
		index.store = true;
		const inStore = await planIndex({
			chunks,
			embedder,
			index,
			external: true,
		});
		expect(inStore.embed).toEqual([]);
		// its filter keys changed, which the store holds with the vector
		const marked = await planIndex({
			chunks: [{ ...chunk("a"), metadata: { area: "x" } }],
			embedder,
			index,
			external: true,
		});
		expect(ids(marked.embed)).toEqual(["a"]);
	});

	test("does not confuse the parts of a hash (#400)", async () => {
		const one = await planIndex({
			chunks: [chunk("a", "3x")],
			embedder: { name: "m", dimensions: 1 },
		});
		const two = await planIndex({
			chunks: [chunk("a", "x")],
			embedder: { name: "m", dimensions: 13 },
		});
		expect(one.embed[0]?.hash).not.toBe(two.embed[0]?.hash);
	});

	test("keeps one of two chunks with an id, the last (#400)", async () => {
		const plan = await planIndex({
			chunks: [chunk("a", "1"), chunk("a", "2")],
		});
		expect(plan.embed.map((entry) => entry.chunk.text)).toEqual(["2"]);
	});

	test("refuses to plan an index backed by a store without it, unless forced (#400)", async () => {
		const index = { ...(await indexOf()), store: true as const };
		await expect(planIndex({ chunks, embedder, index })).rejects.toThrow(
			VectorStoreRequired,
		);
		const forced = await planIndex({ chunks, embedder, index, force: true });
		expect(forced.reason).toBe("forced");
	});
});
