import { InvalidRetrieval } from "./exceptions";
import { filterableOf, matchesFilter } from "./filter";
import { tokenize } from "./tokens";
import type { Chunk, Filter, Metadata } from "./types";

const K1 = 1.2;
const B = 0.75;
const NAME_WEIGHT = 3;

interface Doc {
	readonly id: string;
	/** What a filter is matched against. */
	readonly metadata: Metadata;
	/** The number of tokens, each of the name counted `NAME_WEIGHT` times. */
	length: number;
}

interface Posting {
	readonly doc: Doc;
	/** The occurrences, weighed as `length` is. */
	frequency: number;
}

/** A ranking of chunks by the words of a query, as `lexicalRanker` gives it. */
export interface LexicalRanker {
	rank(
		query: string,
		options: { limit: number; filter?: Filter },
	): { id: string; score: number }[];
}

/**
 * `lexicalRanker`, with the count of the postings its queries have read, so
 * that a test can hold the work done.
 *
 * @internal
 */
export function lexicalIndexOf(
	chunks: readonly Chunk[],
): LexicalRanker & { visited(): number } {
	const postings = new Map<string, Posting[]>();
	let totalLength = 0;
	let visited = 0;
	// the last chunk of an id is the one kept
	const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));

	for (const chunk of byId.values()) {
		const { id, name, text } = chunk;
		const doc: Doc = {
			id,
			metadata: filterableOf(chunk),
			length: 0,
		};
		const counted = new Map<string, Posting>();
		const count = (value: string, weight: number) => {
			for (const token of tokenize(value)) {
				doc.length += weight;
				const posting = counted.get(token);
				if (posting) posting.frequency += weight;
				else counted.set(token, { doc, frequency: weight });
			}
		};
		count(name, NAME_WEIGHT);
		count(text, 1);
		totalLength += doc.length;
		for (const [token, posting] of counted) {
			const list = postings.get(token);
			if (list) list.push(posting);
			else postings.set(token, [posting]);
		}
	}

	const total = byId.size;
	const averageLength = totalLength / total;

	return {
		visited: () => visited,
		rank(query, { limit, filter }) {
			if (!Number.isInteger(limit) || limit < 1) {
				throw new InvalidRetrieval({
					source: "lexicalRanker",
					details: { reason: "limit must be a positive integer" },
				});
			}
			const scores = new Map<Doc, number>();
			for (const token of new Set(tokenize(query))) {
				const list = postings.get(token);
				if (!list) continue;
				const idf = Math.log(
					1 + (total - list.length + 0.5) / (list.length + 0.5),
				);
				for (const { doc, frequency } of list) {
					visited++;
					const norm = K1 * (1 - B + (B * doc.length) / averageLength);
					const score = (idf * frequency * (K1 + 1)) / (frequency + norm);
					scores.set(doc, (scores.get(doc) ?? 0) + score);
				}
			}
			return [...scores]
				.filter(([doc]) => matchesFilter(doc.metadata, filter))
				.map(([doc, score]) => ({ id: doc.id, score }))
				.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
				.slice(0, limit);
		},
	};
}

/**
 * Ranks chunks by the words they share with a query, with BM25: exact names
 * count, so a word of the name weighs 3 times one of the text. The chunks are
 * indexed once, the filter (over their metadata, `kind` and `name`) is applied
 * before the limit, and no model is used.
 */
export function lexicalRanker(chunks: readonly Chunk[]): LexicalRanker {
	const { rank } = lexicalIndexOf(chunks);
	return { rank };
}
