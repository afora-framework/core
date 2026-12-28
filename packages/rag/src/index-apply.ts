/** Carries out a plan of an index, keeping what was done when a step fails. */
import { InvalidVector } from "./exceptions";
import { filterableOf } from "./filter";
import type { ChunkIndex, IndexEntry, IndexPlan } from "./index-plan";
import type { Embedder, VectorStore } from "./types";

const BATCH = 64;

function checked(
	vectors: number[][],
	count: number,
	dimensions: number,
): number[][] {
	const reason =
		vectors.length !== count
			? `the embedder gave ${vectors.length} vectors for ${count} texts`
			: vectors.some(
						(vector) =>
							vector.length !== dimensions || !vector.every(Number.isFinite),
					)
				? `the embedder gave a vector that is not ${dimensions} finite numbers`
				: undefined;
	if (reason) {
		throw new InvalidVector({ source: "applyIndex", details: { reason } });
	}
	return vectors;
}

/**
 * Embeds in batches of 64 what the plan says, and gives `save` the index after
 * each one, so that a failing batch keeps what was done: the next plan asks
 * only for the rest. With a `store`, the vectors go there and not in the
 * index; a rebuild clears it first. `embedder` is the one the plan was made
 * with.
 */
export async function applyIndex(
	plan: IndexPlan,
	{
		embedder,
		store,
		save,
	}: {
		readonly embedder?: Embedder;
		readonly store?: VectorStore;
		save(index: ChunkIndex): Promise<void>;
	},
): Promise<ChunkIndex> {
	const { identity, reason } = plan;
	const done = new Map<string, IndexEntry>(
		plan.keep.map((entry) => [entry.id, entry]),
	);
	// what the index had of a chunk stays until the new one is embedded
	const pending = new Map(plan.embed.map((entry) => [entry.id, entry]));
	const current = (): ChunkIndex => ({
		format: 1,
		...identity,
		chunks: [
			...done.values(),
			...[...pending.values()].flatMap(({ previous }) => previous ?? []),
		].sort((a, b) => (a.id < b.id ? -1 : 1)),
	});
	const add = (
		{ id, hash, chunk }: IndexEntry,
		vector: number[] | undefined,
	) => {
		done.set(id, { id, hash, chunk, ...(vector ? { vector } : {}) });
		pending.delete(id);
	};

	if (store && identity) {
		if (reason) {
			// before the store is emptied: the index must not count on it
			await save({ format: 1, ...identity, chunks: [] });
			await store.clear();
		}
		await store.claim(identity);
		if (!reason && plan.remove.length > 0) await store.remove(plan.remove);
	}

	if (!identity) {
		for (const entry of plan.embed) add(entry, undefined);
	} else {
		for (let at = 0; at < plan.embed.length; at += BATCH) {
			const batch = plan.embed.slice(at, at + BATCH);
			const vectors = checked(
				await (embedder as Embedder).embed(
					batch.map((entry) => entry.chunk.text),
				),
				batch.length,
				identity.dimensions,
			);
			if (store) {
				await store.upsert(
					batch.map(({ id, chunk }, index) => ({
						id,
						vector: vectors[index] as number[],
						metadata: filterableOf(chunk),
					})),
				);
			}
			for (const [index, entry] of batch.entries()) {
				add(entry, store ? undefined : vectors[index]);
			}
			await save(current());
		}
	}
	const index = current();
	await save(index);
	return index;
}
