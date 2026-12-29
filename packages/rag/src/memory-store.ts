import {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
} from "./exceptions";
import { matchesFilter } from "./filter";
import type { IndexIdentity, Metadata, VectorStore } from "./types";

const SOURCE = "inMemoryVectorStore";
const MAX_LIMIT = 1000;

interface Entry {
	/** The vector at length 1, or all zeros. */
	readonly unit: readonly number[];
	readonly metadata: Metadata;
}

const invalidVector = (reason: string) =>
	new InvalidVector({ source: SOURCE, details: { reason } });

function assertFinite(vector: readonly number[]): void {
	// by index, so that a hole in a sparse array is seen
	for (let index = 0; index < vector.length; index++) {
		if (!Number.isFinite(vector[index])) {
			throw invalidVector(`the number at ${index} is not finite`);
		}
	}
}

function assertLength(vector: readonly number[], dimensions: number): void {
	if (vector.length !== dimensions) {
		throw invalidVector(
			`it has ${vector.length} numbers, the index has ${dimensions} dimensions`,
		);
	}
}

function unitOf(vector: readonly number[]): number[] {
	let largest = 0;
	for (const value of vector) largest = Math.max(largest, Math.abs(value));
	if (largest === 0) return vector.map(() => 0);
	// scaled first, so that the squares of very large numbers do not overflow
	const scaled = vector.map((value) => value / largest);
	let squares = 0;
	for (const value of scaled) squares += value * value;
	const length = Math.sqrt(squares);
	return scaled.map((value) => value / length);
}

const copyOf = (metadata: Metadata): Metadata =>
	Object.fromEntries(
		Object.entries(metadata).map(([key, value]) => [
			key,
			Array.isArray(value) ? [...value] : value,
		]),
	) as Metadata;

/**
 * A vector store in the memory of the process: cosine similarity over every
 * item, for tests and small projects. The filter is applied before the limit.
 */
export function inMemoryVectorStore(): VectorStore {
	const entries = new Map<string, Entry>();
	let claimed: IndexIdentity | undefined;

	return {
		identity: async () => claimed && { ...claimed },

		async claim({ embedder, dimensions }) {
			if (!claimed) {
				claimed = { embedder, dimensions };
			} else if (
				claimed.embedder !== embedder ||
				claimed.dimensions !== dimensions
			) {
				throw new EmbedderMismatch({
					source: SOURCE,
					details: {
						index: { ...claimed },
						given: { embedder, dimensions },
					},
				});
			}
		},

		async upsert(items) {
			if (!claimed) {
				throw invalidVector(
					"the index has no identity yet: call claim before upsert",
				);
			}
			const { dimensions } = claimed;
			// all are checked before any is written
			const checked = items.map(({ id, vector, metadata }) => {
				assertLength(vector, dimensions);
				assertFinite(vector);
				return [
					id,
					{ unit: unitOf(vector), metadata: copyOf(metadata) },
				] as const;
			});
			for (const [id, entry] of checked) entries.set(id, entry);
		},

		async search(vector, { limit, filter }) {
			if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
				throw new InvalidRetrieval({
					source: SOURCE,
					details: {
						reason: `limit must be an integer from 1 to ${MAX_LIMIT}`,
					},
				});
			}
			assertFinite(vector);
			if (!claimed) return [];
			assertLength(vector, claimed.dimensions);
			const query = unitOf(vector);
			return [...entries]
				.filter(([, entry]) => matchesFilter(entry.metadata, filter))
				.map(([id, entry]) => ({
					id,
					score: entry.unit.reduce(
						(sum, value, index) => sum + value * (query[index] as number),
						0,
					),
					metadata: entry.metadata,
				}))
				.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
				.slice(0, limit)
				.map((hit) => ({ ...hit, metadata: copyOf(hit.metadata) }));
		},

		async ids(filter, { after, limit }) {
			if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
				throw new InvalidRetrieval({
					source: SOURCE,
					details: {
						reason: `limit must be an integer from 1 to ${MAX_LIMIT}`,
					},
				});
			}
			return [...entries]
				.filter(
					([id, entry]) =>
						(after === undefined || id > after) &&
						matchesFilter(entry.metadata, filter),
				)
				.map(([id]) => id)
				.sort()
				.slice(0, limit);
		},

		async remove(ids) {
			for (const id of ids) entries.delete(id);
		},

		async clear() {
			entries.clear();
			claimed = undefined;
		},
	};
}
