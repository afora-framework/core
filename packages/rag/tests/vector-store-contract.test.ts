import { describe, expect, it, test } from "bun:test";
import {
	type Filter,
	inMemoryVectorStore,
	type Metadata,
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

const passes = (metadata: Metadata, filter: Filter = {}) =>
	Object.entries(filter).every(([key, value]) => {
		const own = metadata[key];
		return Array.isArray(own) ? own.includes(value as string) : own === value;
	});

/** A store that filters by `matches` in place of the memory store's rule. */
const filtering = (
	matches: (metadata: Metadata, filter: Filter) => boolean,
): (() => VectorStore) =>
	broken((store) => ({
		search: async (vector, { limit, filter }) =>
			(await store.search(vector, { limit: 1000 }))
				.filter((hit) => !filter || matches(hit.metadata, filter))
				.slice(0, limit),
	}));

/** A store whose hits are changed by `change`. */
const answering = (
	change: (
		hits: Awaited<ReturnType<VectorStore["search"]>>,
	) => Awaited<ReturnType<VectorStore["search"]>>,
) =>
	broken((store) => ({
		search: async (vector, options) =>
			change(await store.search(vector, options)),
	}));

/** A store that keeps the first of what an id is written with. */
const keeping = (part: "vector" | "metadata") =>
	broken((store) => {
		const first = new Map<string, { vector: number[]; metadata: Metadata }>();
		return {
			upsert: (items) =>
				store.upsert(
					items.map((item) => {
						const known = first.get(item.id) ?? item;
						first.set(item.id, known);
						return { ...item, [part]: known[part] };
					}),
				),
		};
	});

/** A store still written to `ids(filter, { after, limit })`, in plain JavaScript. */
const oldSignature = broken((store) => {
	const ids = async (
		filter: Filter = {},
		{ after, limit = 1000 }: { after?: string; limit?: number } = {},
	) => (await store.ids?.({ filter, after, limit })) ?? [];
	return { ids: ids as unknown as NonNullable<VectorStore["ids"]> };
});

/** One wrong store or more for each case of the kit, by the name of the case. */
const WRONG: Readonly<Record<string, Record<string, () => VectorStore>>> = {
	"answers [] and has no identity while empty": {
		"is born claimed": broken((store) => ({
			identity: async () =>
				(await store.identity()) ?? { embedder: "", dimensions: 3 },
		})),
	},
	"keeps the identity it was claimed with": {
		"gives back a part of it": broken((store) => ({
			identity: async () => {
				const identity = await store.identity();
				return identity && { ...identity, dimensions: 0 };
			},
		})),
	},
	"refuses another embedder": {
		"does not check it": broken((store) => ({
			claim: async (identity) => {
				if (!(await store.identity())) await store.claim(identity);
			},
		})),
	},
	"forgets everything on clear, the identity too": {
		"does not clear": broken(() => ({ clear: async () => {} })),
	},
	"replaces the item of an id it has": {
		"keeps the first vector": keeping("vector"),
		"keeps the first metadata": keeping("metadata"),
		"merges the metadata": broken((store) => {
			const written = new Map<string, Metadata>();
			return {
				upsert: (items) =>
					store.upsert(
						items.map((item) => {
							const metadata = { ...written.get(item.id), ...item.metadata };
							written.set(item.id, metadata);
							return { ...item, metadata };
						}),
					),
			};
		}),
	},
	"orders by similarity": {
		"gives the farthest first": answering((hits) => [...hits].reverse()),
	},
	"scores the closer higher": {
		"scores by distance": answering((hits) =>
			hits.map((hit) => ({ ...hit, score: 1 - hit.score })),
		),
	},
	"orders equal scores by id": {
		"gives them as they were written": broken((store) => {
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
		}),
	},
	"gives no more than the limit": {
		"gives one more": broken((store) => ({
			search: (vector, options) =>
				store.search(vector, { ...options, limit: options.limit + 1 }),
		})),
	},
	"filters by equality on every key": {
		"matches a part of a string": filtering((metadata, filter) =>
			Object.entries(filter).every(([key, value]) => {
				const own = metadata[key];
				return typeof own === "string" && typeof value === "string"
					? own.includes(value)
					: passes(metadata, { [key]: value });
			}),
		),
		"matches any key": filtering((metadata, filter) =>
			Object.entries(filter).some(([key, value]) =>
				passes(metadata, { [key]: value }),
			),
		),
		"compares as text": filtering((metadata, filter) =>
			Object.entries(filter).every(([key, value]) =>
				Array.isArray(metadata[key])
					? passes(metadata, { [key]: value })
					: String(metadata[key]) === String(value),
			),
		),
	},
	"matches a list that contains the value, and nothing on a missing key": {
		"lets a missing key match": filtering((metadata, filter) =>
			Object.entries(filter).every(
				([key, value]) =>
					!(key in metadata) || passes(metadata, { [key]: value }),
			),
		),
		"does not look inside a list": filtering((metadata, filter) =>
			Object.entries(filter).every(([key, value]) => metadata[key] === value),
		),
	},
	"filters before the limit": {
		"filters after its cut": broken((store) => ({
			search: async (vector, { limit, filter }) =>
				(await store.search(vector, { limit })).filter((hit) =>
					passes(hit.metadata, filter),
				),
		})),
	},
	"lists the ids that pass a filter, a page at a time, when it can": {
		"ignores the filter": broken((store) => ({
			ids: async (options) =>
				(await store.ids?.({ ...options, filter: {} })) ?? [],
		})),
		"ignores after": broken((store) => ({
			ids: async ({ filter, limit }) =>
				(await store.ids?.({ filter, limit })) ?? [],
		})),
		"reads the options as its filter": oldSignature,
		"filters after the limit": broken((store) => {
			const written = new Map<string, Metadata>();
			return {
				upsert: async (items) => {
					await store.upsert(items);
					for (const { id, metadata } of items) written.set(id, metadata);
				},
				ids: async ({ filter, after, limit }) =>
					((await store.ids?.({ after, limit })) ?? []).filter((id) =>
						passes(written.get(id) ?? {}, filter),
					),
			};
		}),
	},
	"goes on listing after the ids it gave were removed, when it can": {
		"takes after for a place in what is left": (() => {
			return broken((store) => {
				const given: string[] = [];
				return {
					ids: async ({ filter, after, limit }) => {
						const all = (await store.ids?.({ filter, limit: 1000 })) ?? [];
						const at = after === undefined ? 0 : given.indexOf(after) + 1;
						const page = all.slice(at, at + limit);
						given.push(...page);
						return page;
					},
				};
			});
		})(),
	},
	"gives fewer than the limit only when no more are left": {
		"caps a page of ids": broken((store) => ({
			ids: async (options) =>
				(await store.ids?.({
					...options,
					limit: Math.min(options.limit, 100),
				})) ?? [],
		})),
		"caps a search": broken((store) => ({
			search: (vector, options) =>
				store.search(vector, {
					...options,
					limit: Math.min(options.limit, 100),
				}),
		})),
	},
	"removes what it is told to": {
		"forgets deletes": broken(() => ({ remove: async () => {} })),
	},
	"refuses a vector of the wrong dimensions": {
		"pads or cuts it": broken((store) => {
			const fit = (vector: number[]) => [0, 1, 2].map((at) => vector[at] ?? 0);
			return {
				upsert: (items) =>
					store.upsert(
						items.map((item) => ({ ...item, vector: fit(item.vector) })),
					),
				search: (vector, options) => store.search(fit(vector), options),
			};
		}),
	},
	"refuses a number that is not finite": {
		"takes it as 0": broken((store) => {
			const finite = (vector: number[]) =>
				vector.map((value) => (Number.isFinite(value) ? value : 0));
			return {
				upsert: (items) =>
					store.upsert(
						items.map((item) => ({ ...item, vector: finite(item.vector) })),
					),
				search: (vector, options) => store.search(finite(vector), options),
			};
		}),
	},
	"gives the metadata as it was written": {
		"drops what is false or 0": answering((hits) =>
			hits.map((hit) => ({
				...hit,
				metadata: Object.fromEntries(
					Object.entries(hit.metadata).filter(([, value]) => value),
				),
			})),
		),
	},
	"shares nothing with another store": {
		"is one store for all": (() => {
			const only = inMemoryVectorStore();
			return () => only;
		})(),
	},
};

describe("vectorStoreContract fails a store that (#397)", () => {
	test("passes the store it is built on (#397)", async () => {
		expect(await failed(broken(() => ({})))).toEqual([]);
	});

	test("has a wrong store for every case of the kit (#397)", async () => {
		const names: string[] = [];
		vectorStoreContract(
			{
				describe: (_, body) => body(),
				it: (name) => {
					names.push(name);
				},
				expect,
			},
			inMemoryVectorStore,
		);
		expect(Object.keys(WRONG)).toEqual(names);
		expect(names).toHaveLength(20);
	});

	for (const [name, stores] of Object.entries(WRONG)) {
		for (const [fault, make] of Object.entries(stores)) {
			test(`${fault}, by "${name}" (#397)`, async () => {
				expect(await failed(make)).toContain(name);
			});
		}
	}
});

describe("VectorStore.ids (#404)", () => {
	test("ids takes one object and filters by it (#404)", async () => {
		const store = inMemoryVectorStore();
		await store.claim({ embedder: "e", dimensions: 1 });
		await store.upsert(
			["a", "b", "c"].map((id) => ({
				id,
				vector: [1],
				metadata: { odd: id !== "b" },
			})),
		);
		expect(await store.ids?.({ limit: 10 })).toEqual(["a", "b", "c"]);
		expect(await store.ids?.({ filter: {}, limit: 10 })).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(await store.ids?.({ filter: { odd: true }, limit: 1 })).toEqual([
			"a",
		]);
		expect(
			await store.ids?.({ filter: { odd: true }, after: "a", limit: 10 }),
		).toEqual(["c"]);
	});

	test("a store of the old signature fails the kit (#404)", async () => {
		expect(await failed(oldSignature)).toContain(
			"lists the ids that pass a filter, a page at a time, when it can",
		);
	});
});
