import { describe, expect, it, test } from "bun:test";
import {
	type Filter,
	inMemoryVectorStore,
	type VectorStore,
} from "@afora/rag/experimental";
import { vectorStoreContract } from "@afora/rag/testing";
import { failuresOf } from "./kit-harness";

vectorStoreContract({ describe, it, expect }, inMemoryVectorStore, {
	name: "inMemoryVectorStore (#397)",
});

/** The memory store, with some of its methods replaced. */
function broken(
	replace: (store: VectorStore) => Partial<VectorStore>,
): () => VectorStore {
	return () => {
		const store = inMemoryVectorStore();
		return { ...store, ...replace(store) };
	};
}

const failed = (make: () => VectorStore) =>
	failuresOf((runner) => vectorStoreContract(runner, make));

const passes = (metadata: Record<string, unknown>, filter: Filter = {}) =>
	Object.entries(filter).every(([key, value]) => {
		const own = metadata[key];
		return Array.isArray(own) ? own.includes(value) : own === value;
	});

describe("vectorStoreContract fails a store that (#397)", () => {
	test("passes the store it is built on (#397)", async () => {
		expect(await failed(broken(() => ({})))).toEqual([]);
	});

	test("filters after its cut (#397)", async () => {
		const make = broken((store) => ({
			search: async (vector, { limit, filter }) =>
				(await store.search(vector, { limit })).filter((hit) =>
					passes(hit.metadata, filter),
				),
		}));
		expect(await failed(make)).toContain("filters before the limit");
	});

	test("does not check the dimensions (#397)", async () => {
		// pads or cuts to 3 numbers, and leaves what is not finite
		const fit = (vector: number[]) => [0, 1, 2].map((at) => vector[at] ?? 0);
		const make = broken((store) => ({
			upsert: (items) =>
				store.upsert(
					items.map((item) => ({ ...item, vector: fit(item.vector) })),
				),
			search: (vector, options) => store.search(fit(vector), options),
		}));
		expect(await failed(make)).toEqual([
			"refuses a vector of the wrong dimensions",
		]);
	});

	test("forgets deletes (#397)", async () => {
		const make = broken(() => ({ remove: async () => {} }));
		expect(await failed(make)).toEqual(["removes what it is told to"]);
	});

	test("does not check its identity (#397)", async () => {
		const make = broken((store) => ({
			claim: async (identity) => {
				if (!(await store.identity())) await store.claim(identity);
			},
		}));
		expect(await failed(make)).toEqual(["refuses another embedder"]);
	});

	test("gives equal scores in the order they were written (#397)", async () => {
		const make = broken((store) => {
			const written: string[] = [];
			return {
				upsert: async (items) => {
					await store.upsert(items);
					written.push(...items.map((item) => item.id));
				},
				search: async (vector, options) =>
					(await store.search(vector, options)).sort(
						(a, b) =>
							b.score - a.score ||
							written.indexOf(a.id) - written.indexOf(b.id),
					),
			};
		});
		expect(await failed(make)).toEqual(["orders equal scores by id"]);
	});

	test("scores by distance (#397)", async () => {
		const make = broken((store) => ({
			search: async (vector, options) =>
				(await store.search(vector, options)).map((hit) => ({
					...hit,
					score: 1 - hit.score,
				})),
		}));
		expect(await failed(make)).toContain("scores the closer higher");
	});
});
