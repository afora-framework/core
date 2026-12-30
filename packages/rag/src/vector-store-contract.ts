import type { ContractRunner } from "@afora/core/testing";
import { ensure, rejects } from "./kit";
import type { Filter, Metadata, VectorStore } from "./types";

/** What {@link vectorStoreContract} takes besides the runner and the store. */
export interface VectorStoreContractOptions {
	/** Names the suite: `vector store contract (<name>)`. */
	readonly name?: string;
}

const IDENTITY = { embedder: "contract", dimensions: 3 };

// All of length 1, so that cosine, dot product and distance agree on the order.
const EAST = [1, 0, 0];
const NORTH_EAST = [0.6, 0.8, 0];
const NORTH = [0, 1, 0];
const WEST = [-1, 0, 0];

const item = (id: string, vector: number[], metadata: Metadata = {}) => ({
	id,
	vector: [...vector],
	metadata,
});

/**
 * Checks that a store keeps the `VectorStore` port. `makeStore` gives a new,
 * empty store that takes vectors of 3 dimensions, and that shares nothing with
 * the ones it gave before. A case added later is a minor change.
 */
export function vectorStoreContract(
	{ describe, it, expect }: ContractRunner,
	makeStore: () => VectorStore | Promise<VectorStore>,
	{ name }: VectorStoreContractOptions = {},
): void {
	const claimed = async (): Promise<VectorStore> => {
		const store = await makeStore();
		await store.claim({ ...IDENTITY });
		return store;
	};
	const ids = async (
		store: VectorStore,
		options: { limit?: number; filter?: Filter; vector?: number[] } = {},
	): Promise<string[]> => {
		const { limit = 10, filter, vector = EAST } = options;
		const hits = await store.search([...vector], { limit, filter });
		return hits.map((hit) => hit.id);
	};

	describe(`vector store contract${name ? ` (${name})` : ""}`, () => {
		it("answers [] and has no identity while empty", async () => {
			const store = await makeStore();
			expect(await store.identity()).toBe(undefined);
			expect(await ids(store)).toEqual([]);
			await store.claim({ ...IDENTITY });
			expect(await ids(store)).toEqual([]);
		});

		it("keeps the identity it was claimed with", async () => {
			const store = await claimed();
			await store.claim({ ...IDENTITY });
			expect(await store.identity()).toEqual(IDENTITY);
		});

		it("refuses another embedder", async () => {
			const store = await claimed();
			for (const other of [
				{ ...IDENTITY, embedder: "other" },
				{ ...IDENTITY, dimensions: 4 },
			]) {
				await rejects(
					() => store.claim(other),
					"`claim` of another identity",
					"EmbedderMismatch",
				);
			}
			expect(await store.identity()).toEqual(IDENTITY);
		});

		it("forgets everything on clear, the identity too", async () => {
			const store = await claimed();
			await store.upsert([item("a", EAST)]);
			await store.clear();
			expect(await store.identity()).toBe(undefined);
			expect(await ids(store)).toEqual([]);
			await store.claim({ ...IDENTITY, embedder: "other" });
			expect(await ids(store)).toEqual([]);
		});

		it("replaces the item of an id it has", async () => {
			const store = await claimed();
			await store.upsert([
				item("a", EAST, { version: 1, old: true }),
				item("b", NORTH_EAST),
			]);
			await store.upsert([item("a", NORTH, { version: 2 })]);
			// the vector moved, and no key of the first metadata is left
			const hits = await store.search([...EAST], { limit: 10 });
			expect(hits.map(({ id, metadata }) => ({ id, metadata }))).toEqual([
				{ id: "b", metadata: {} },
				{ id: "a", metadata: { version: 2 } },
			]);
		});

		it("orders by similarity", async () => {
			const store = await claimed();
			await store.upsert([
				item("a", WEST),
				item("b", NORTH_EAST),
				item("c", NORTH),
				item("d", EAST),
			]);
			expect(await ids(store)).toEqual(["d", "b", "c", "a"]);
		});

		it("scores the closer higher", async () => {
			const store = await claimed();
			await store.upsert([
				item("a", EAST),
				item("b", NORTH_EAST),
				item("c", NORTH),
			]);
			const hits = await store.search([...EAST], { limit: 3 });
			const score = (id: string) =>
				hits.find((hit) => hit.id === id)?.score ?? Number.NaN;
			ensure(
				score("a") > score("b") && score("b") > score("c"),
				"A score is a similarity: the closer item must score higher.",
			);
		});

		it("orders equal scores by id", async () => {
			const store = await claimed();
			await store.upsert([item("c", EAST), item("a", EAST)]);
			await store.upsert([item("d", EAST), item("b", EAST)]);
			expect(await ids(store)).toEqual(["a", "b", "c", "d"]);
			expect(await ids(store, { limit: 2 })).toEqual(["a", "b"]);
		});

		it("gives no more than the limit", async () => {
			const store = await claimed();
			await store.upsert([item("a", EAST), item("b", NORTH)]);
			expect(await ids(store, { limit: 1 })).toEqual(["a"]);
			expect(await ids(store, { limit: 5 })).toEqual(["a", "b"]);
		});

		it("filters by equality on every key", async () => {
			const store = await claimed();
			await store.upsert([
				item("a", EAST, { kind: "entity", line: 1, open: true }),
				item("b", EAST, { kind: "entity", line: 2, open: false }),
				item("c", EAST, { kind: "useCase", line: 1, open: false }),
			]);
			const cases: [Filter, string[]][] = [
				[{ kind: "entity" }, ["a", "b"]],
				[{ line: 1 }, ["a", "c"]],
				[{ open: false }, ["b", "c"]],
				[{ kind: "entity", line: 2 }, ["b"]],
				[{ line: "1" }, []],
				[{ kind: "none" }, []],
				[{ kind: "ent" }, []],
			];
			for (const [filter, expected] of cases) {
				expect(await ids(store, { filter })).toEqual(expected);
			}
		});

		it("matches a list that contains the value, and nothing on a missing key", async () => {
			const store = await claimed();
			await store.upsert([
				item("a", EAST, { tags: ["x", "y"] }),
				item("b", EAST, { tags: [] }),
				item("c", EAST),
			]);
			expect(await ids(store, { filter: { tags: "y" } })).toEqual(["a"]);
			expect(await ids(store, { filter: { tags: "z" } })).toEqual([]);
			expect(await ids(store, { filter: { other: "y" } })).toEqual([]);
		});

		it("filters before the limit", async () => {
			const store = await claimed();
			await store.upsert(
				Array.from({ length: 100 }, (_, at) =>
					item(`near-${at}`, EAST, { kind: "hidden" }),
				),
			);
			await store.upsert(
				["far-1", "far-2", "far-3"].map((id) =>
					item(id, NORTH, { kind: "allowed" }),
				),
			);
			expect(
				await ids(store, { limit: 3, filter: { kind: "allowed" } }),
			).toEqual(["far-1", "far-2", "far-3"]);
		});

		/** The store, `undefined` with a note when it does not list its ids. */
		const listing = async () => {
			const store = await claimed();
			if (store.ids) return store;
			console.info(
				`vector store contract${name ? ` (${name})` : ""}: SKIPPED, the store has no ids()`,
			);
			return undefined;
		};

		it("lists the ids that pass a filter, a page at a time, when it can", async () => {
			const store = await listing();
			if (!store) return;
			await store.upsert(
				["c", "a", "d", "b"].map((id) =>
					item(id, EAST, { kind: id === "d" ? "other" : "one" }),
				),
			);
			const filter = { kind: "one" };
			const first = await store.ids?.({ filter, limit: 2 });
			const rest = await store.ids?.({
				filter,
				limit: 2,
				after: first?.[1] as string,
			});
			expect([...(first ?? []), ...(rest ?? [])].sort()).toEqual([
				"a",
				"b",
				"c",
			]);
			expect(rest?.length).toBe(1);
		});

		it("goes on listing after the ids it gave were removed, when it can", async () => {
			const store = await listing();
			if (!store) return;
			await store.upsert(["a", "b", "c"].map((id) => item(id, EAST)));
			const first = (await store.ids?.({ limit: 2 })) ?? [];
			await store.remove(first);
			const rest = await store.ids?.({
				limit: 2,
				after: first[1] as string,
			});
			expect([...first, ...(rest ?? [])].sort()).toEqual(["a", "b", "c"]);
		});

		it("gives fewer than the limit only when no more are left", async () => {
			const store = await claimed();
			const all = Array.from({ length: 1001 }, (_, at) => `item-${at}`);
			for (let at = 0; at < all.length; at += 100) {
				await store.upsert(all.slice(at, at + 100).map((id) => item(id, EAST)));
			}
			const hits = await store.search([...EAST], { limit: 1000 });
			expect(hits.length).toBe(1000);
			if (!store.ids) return;
			const first = await store.ids({ limit: 1000 });
			expect(first.length).toBe(1000);
			const rest = await store.ids({
				limit: 1000,
				after: first.at(-1) as string,
			});
			expect([...first, ...rest].sort()).toEqual([...all].sort());
		});

		it("removes what it is told to", async () => {
			const store = await claimed();
			await store.upsert([item("a", EAST), item("b", NORTH)]);
			await store.remove(["a"]);
			expect(await ids(store)).toEqual(["b"]);
			await store.remove(["a", "unknown"]);
			await store.remove([]);
			expect(await ids(store)).toEqual(["b"]);
			expect(await store.identity()).toEqual(IDENTITY);
		});

		it("refuses a vector of the wrong dimensions", async () => {
			const store = await claimed();
			for (const vector of [
				[1, 0],
				[1, 0, 0, 0],
			]) {
				await rejects(
					() => store.upsert([item("a", vector)]),
					`\`upsert\` of ${vector.length} numbers`,
				);
				await rejects(
					() => store.search(vector, { limit: 1 }),
					`\`search\` with ${vector.length} numbers`,
				);
			}
			expect(await ids(store)).toEqual([]);
		});

		it("refuses a number that is not finite", async () => {
			const store = await claimed();
			for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
				const vector = [value, 0, 0];
				await rejects(
					() => store.upsert([item("a", vector)]),
					`\`upsert\` of ${value}`,
				);
				await rejects(
					() => store.search(vector, { limit: 1 }),
					`\`search\` with ${value}`,
				);
			}
			expect(await ids(store)).toEqual([]);
		});

		it("gives the metadata as it was written", async () => {
			const store = await claimed();
			const metadata = {
				text: "Ação",
				count: 0,
				open: false,
				tags: ["x", "y"],
			};
			await store.upsert([item("a", EAST, metadata), item("b", NORTH)]);
			const hits = await store.search([...EAST], { limit: 2 });
			expect(hits.map((hit) => hit.metadata)).toEqual([metadata, {}]);
		});

		it("shares nothing with another store", async () => {
			const first = await claimed();
			await first.upsert([item("a", EAST)]);
			const second = await makeStore();
			expect(await second.identity()).toBe(undefined);
			expect(await ids(second)).toEqual([]);
		});
	});
}
