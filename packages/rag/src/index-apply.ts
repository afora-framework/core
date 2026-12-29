/** Carries out a plan of an index, keeping what was done when a step fails. */
import {
	EmbedderMismatch,
	ForeignVectorStore,
	InvalidVector,
} from "./exceptions";
import { filterableOf } from "./filter";
import type { ChunkIndex, IndexEntry, IndexPlan } from "./index-plan";
import type { Embedder, IndexIdentity, VectorStore } from "./types";

/** The most a store is asked for, to see whose ids it holds. */
const SEEN = 1000;

/**
 * Throws when `store` may not be this index's: claimed by another embedder, or
 * with ids the index did not write. The port lists nothing, so the ids are
 * those of the 1,000 nearest to one vector.
 */
async function refuseAnother(
	store: VectorStore,
	identity: IndexIdentity,
	known: readonly string[],
): Promise<void> {
	const held = await store.identity();
	if (!held) return;
	if (
		held.embedder !== identity.embedder ||
		held.dimensions !== identity.dimensions
	) {
		throw new EmbedderMismatch({
			source: "applyIndex",
			details: { index: held, given: identity },
		});
	}
	const probe = Array.from({ length: identity.dimensions }, (_, at) =>
		at === 0 ? 1 : 0,
	);
	const written = new Set(known);
	const foreign = (await store.search(probe, { limit: SEEN })).filter(
		(hit) => !written.has(hit.id),
	);
	if (foreign.length > 0) {
		throw new ForeignVectorStore({
			source: "applyIndex",
			details: { ids: foreign.slice(0, 3).map((hit) => hit.id) },
		});
	}
}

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
 * index; it is cleared only by a forced plan, and otherwise refused when it
 * may be another's. `embedder` is the one the plan was made with.
 *
 * Before the store is touched, the index is saved with no hash for what is
 * about to change, so that a run killed at any point is made good by the next.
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
	const pending = new Map(plan.embed.map((entry) => [entry.id, entry]));
	const removing = new Map<string, IndexEntry>();
	/** The ids the store may hold anything of. */
	const unsure = new Set<string>();
	// what has no hash is embedded again, and its id stays known until then
	const unhashed = ({ id, chunk }: IndexEntry): IndexEntry => ({
		id,
		hash: "",
		chunk,
	});
	const current = (): ChunkIndex => ({
		format: 1,
		...identity,
		...(store ? { store: true as const } : {}),
		chunks: [
			...done.values(),
			// what the index had of a chunk stays until the new one is embedded
			...[...pending.values()].flatMap((entry) =>
				unsure.has(entry.id) ? unhashed(entry) : (entry.previous ?? []),
			),
			...[...removing.values()].map(unhashed),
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
		const gone = new Set(plan.remove);
		for (const entry of plan.known) {
			if (gone.has(entry.id)) removing.set(entry.id, entry);
		}
		if (reason === "forced") {
			// the ids of the old index and of this one, none of them to count on
			const all = new Map(
				[...plan.known, ...plan.embed].map((entry) => [entry.id, entry]),
			);
			await save({ ...current(), chunks: [...all.values()].map(unhashed) });
			await store.clear();
			removing.clear();
		} else {
			await refuseAnother(
				store,
				identity,
				plan.known.map((entry) => entry.id),
			);
		}
		if (!(await store.identity())) {
			// an empty store holds nothing the index may count on
			for (const entry of done.values()) pending.set(entry.id, entry);
			done.clear();
			removing.clear();
			await save({ ...current(), chunks: [] });
		}
		await store.claim(identity);
		if (removing.size > 0) {
			await save(current());
			await store.remove([...removing.keys()]);
			removing.clear();
			await save(current());
		}
	}

	if (!identity) {
		for (const entry of plan.embed) add(entry, undefined);
	} else {
		const queue = [...pending.values()];
		for (let at = 0; at < queue.length; at += BATCH) {
			const batch = queue.slice(at, at + BATCH);
			const vectors = checked(
				await (embedder as Embedder).embed(
					batch.map((entry) => entry.chunk.text),
					{ as: "document" },
				),
				batch.length,
				identity.dimensions,
			);
			if (store) {
				for (const { id } of batch) unsure.add(id);
				await save(current());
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
