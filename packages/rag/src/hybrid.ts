import {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
} from "./exceptions";
import { filterableOf, matchesFilter } from "./filter";
import { lexicalRanker } from "./lexical";
import type {
	Chunk,
	Embedder,
	Filter,
	Hit,
	Reranker,
	RetrievedHit,
	Retriever,
	VectorStore,
} from "./types";

const SOURCE = "hybridRetriever";
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 1000;
/** The constant of reciprocal rank fusion. */
const RRF_K = 60;

const invalid = (reason: string) =>
	new InvalidRetrieval({ source: SOURCE, details: { reason } });

/**
 * A retriever that fuses a lexical ranking (BM25) and a vector ranking by
 * reciprocal rank fusion. Without `embedder` and `store` it is lexical only,
 * and so is a call that finds the store empty and unclaimed. It does not write
 * to the store: index the chunks there first.
 *
 * A filter means the same for both rankings and for `refs`: it is matched
 * against the metadata, `kind` and `name` of the chunk.
 */
export function hybridRetriever({
	embedder,
	store,
	chunks,
	reranker,
	expand,
}: {
	readonly embedder?: Embedder;
	readonly store?: VectorStore;
	readonly chunks: readonly Chunk[];
	readonly reranker?: Reranker;
	/** `1` adds the chunks that the hits refer to. */
	readonly expand?: 1;
}): Retriever {
	if (!embedder !== !store) {
		throw invalid("give both `embedder` and `store`, or neither");
	}
	const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
	const lexical = lexicalRanker(chunks);

	const passes = (id: string, filter: Filter | undefined) => {
		const chunk = byId.get(id);
		return !!chunk && matchesFilter(filterableOf(chunk), filter);
	};

	const hitOf = (
		chunk: Chunk,
		score: number,
		via: RetrievedHit["via"],
	): RetrievedHit => ({
		id: chunk.id,
		score,
		metadata: filterableOf(chunk),
		chunk,
		via,
	});

	/** The ids of the vector ranking, best first, `undefined` with no index. */
	async function vectorRanking(
		query: string,
		cut: number,
		filter: Filter | undefined,
	): Promise<string[] | undefined> {
		if (!embedder || !store) return undefined;
		const index = await store.identity();
		if (!index) return undefined;
		const given = {
			embedder: embedder.name,
			dimensions: embedder.dimensions,
		};
		if (
			index.embedder !== given.embedder ||
			index.dimensions !== given.dimensions
		) {
			throw new EmbedderMismatch({
				source: SOURCE,
				details: { index, given },
			});
		}
		const [vector] = await embedder.embed([query], { as: "query" });
		if (!vector) {
			throw new InvalidVector({
				source: SOURCE,
				details: { reason: "the embedder gave no vector for the query" },
			});
		}
		const limit = Math.min(cut, MAX_LIMIT);
		const first = await store.search(vector, { limit, filter });
		let ranked = rankedOf(first, filter);
		const filtered = !!filter && Object.keys(filter).length > 0;
		// Short after the drops, with more to be had: rows with no chunk or with
		// old metadata took their places, or the store lacks a key of the filter.
		if (ranked.length < limit && (filtered || first.length >= limit)) {
			const more = await store.search(vector, { limit: MAX_LIMIT, filter });
			const all = filtered
				? await store.search(vector, { limit: MAX_LIMIT })
				: [];
			ranked = rankedOf([...first, ...more, ...all], filter);
		}
		return ranked.slice(0, cut);
	}

	/** The ids of the hits that have a chunk that passes, best first, once each. */
	function rankedOf(
		hits: readonly Hit[],
		filter: Filter | undefined,
	): string[] {
		const sorted = [...hits].sort(
			(a, b) => b.score - a.score || (a.id < b.id ? -1 : 1),
		);
		return [...new Set(sorted.map((hit) => hit.id))].filter((id) =>
			passes(id, filter),
		);
	}

	/** The chunks the hits refer to that are not among them. */
	function referred(
		hits: readonly RetrievedHit[],
		limit: number,
		filter: Filter | undefined,
		dropped: ReadonlySet<string>,
	): RetrievedHit[] {
		const present = new Set(hits.map((hit) => hit.id));
		const added: RetrievedHit[] = [];
		for (const id of hits.flatMap((hit) => hit.chunk.refs)) {
			if (added.length === limit) break;
			if (present.has(id) || dropped.has(id) || !passes(id, filter)) {
				continue;
			}
			present.add(id);
			added.push(hitOf(byId.get(id) as Chunk, 0, "ref"));
		}
		return added;
	}

	return {
		async retrieve(query, { limit = DEFAULT_LIMIT, filter } = {}) {
			if (query.trim() === "") throw invalid("the query is empty");
			if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
				throw invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
			}
			const cut = Math.max(50, 5 * limit);
			const rankings = [
				lexical.rank(query, { limit: cut, filter }).map((hit) => hit.id),
				(await vectorRanking(query, cut, filter)) ?? [],
			];
			const scores = new Map<string, number>();
			for (const ranking of rankings) {
				ranking.forEach((id, index) => {
					scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + index + 1));
				});
			}
			let hits = [...scores]
				.sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
				.map(([id, score]) => hitOf(byId.get(id) as Chunk, score, "match"));

			let dropped: ReadonlySet<string> = new Set();
			if (reranker && hits.length > 0) {
				// It is given copies: it may reorder or drop, and nothing else.
				const left = new Map(hits.map((hit) => [hit.id, hit]));
				const ranked = await reranker.rerank(
					query,
					hits.map((hit) => ({ ...hit })),
				);
				hits = ranked.flatMap(({ id }) => {
					const own = left.get(id);
					left.delete(id);
					return own ? [own] : [];
				});
				dropped = new Set(left.keys());
			}
			hits = hits.slice(0, limit);
			return expand === 1
				? [...hits, ...referred(hits, limit, filter, dropped)]
				: hits;
		},
	};
}
