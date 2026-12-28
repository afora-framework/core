/** What an index has, and what has to be done to it for a list of chunks. */
import { VectorStoreRequired } from "./exceptions";
import { filterableOf } from "./filter";
import type { Chunk, Embedder, IndexIdentity } from "./types";

/** A chunk of an index, with the hash its vector was made from. */
export interface IndexEntry {
	id: string;
	hash: string;
	chunk: Chunk;
	/** Left out without an embedder, and when a vector store holds them. */
	vector?: number[];
}

/** An index of chunks, as `.afora/rag/index.json` holds it. */
export interface ChunkIndex {
	format: 1;
	/** Left out in an index built without an embedder. */
	embedder?: string;
	dimensions?: number;
	/** Set when a vector store holds the vectors, and not the index. */
	store?: true;
	chunks: IndexEntry[];
}

export interface IndexPlan {
	identity?: IndexIdentity;
	/** The new and changed chunks; `previous` is what the index has of them. */
	embed: (IndexEntry & { previous?: IndexEntry })[];
	/** The ids of the index that are no chunk anymore. */
	remove: string[];
	keep: IndexEntry[];
	/** What the index had: its ids are those it wrote to a vector store. */
	known: IndexEntry[];
	/** Why everything is embedded. */
	reason?: "new" | "embedder" | "forced";
}

/** SHA-256 of the parts, each with its length so that none runs into the next. */
async function hashOf(parts: readonly string[]): Promise<string> {
	const encoder = new TextEncoder();
	const text = parts
		.map((part) => `${encoder.encode(part).length}:${part}`)
		.join("");
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

const filterKeys = (chunk: Chunk): string =>
	JSON.stringify(Object.entries(filterableOf(chunk)).sort());

/**
 * What to embed, remove and keep so that `index` is one of `chunks`. A chunk
 * is embedded again when its text, the embedder's name or its dimensions
 * changed. With `external`, the vectors are in a store of their own, and a
 * chunk whose metadata changed is embedded again, so that the store gets it.
 * An index backed by a store is not planned without it, unless forced:
 * `VectorStoreRequired`.
 */
export async function planIndex({
	chunks,
	index,
	embedder,
	force = false,
	external = false,
}: {
	readonly chunks: readonly Chunk[];
	readonly index?: ChunkIndex;
	readonly embedder?: Pick<Embedder, "name" | "dimensions">;
	readonly force?: boolean;
	readonly external?: boolean;
}): Promise<IndexPlan> {
	if (index?.store && !external && !force) {
		throw new VectorStoreRequired({
			source: "planIndex",
			details: {
				index: {
					embedder: index.embedder as string,
					dimensions: index.dimensions as number,
				},
			},
		});
	}
	const identity = embedder && {
		embedder: embedder.name,
		dimensions: embedder.dimensions,
	};
	const reason = force
		? "forced"
		: !index
			? "new"
			: index.embedder !== identity?.embedder ||
					index.dimensions !== identity?.dimensions
				? "embedder"
				: undefined;
	const before = new Map(index?.chunks.map((entry) => [entry.id, entry]));
	const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
	const plan: IndexPlan = {
		...(identity ? { identity } : {}),
		embed: [],
		remove: [...before.keys()].filter((id) => !byId.has(id)),
		keep: [],
		known: index?.chunks ?? [],
		...(reason ? { reason } : {}),
	};
	for (const [id, chunk] of byId) {
		const hash = await hashOf([
			"1",
			identity?.embedder ?? "",
			String(identity?.dimensions ?? 0),
			chunk.text,
		]);
		let previous = reason ? undefined : before.get(id);
		// the index held the vectors itself: the store has none of them
		if (previous && external && !index?.store) {
			previous = { id, hash: "", chunk: previous.chunk };
		}
		const held =
			previous?.hash === hash &&
			(!identity ||
				(external
					? filterKeys(previous.chunk) === filterKeys(chunk)
					: previous.vector !== undefined));
		if (held) {
			const vector = external ? undefined : previous?.vector;
			plan.keep.push({ id, hash, chunk, ...(vector ? { vector } : {}) });
		} else {
			plan.embed.push({
				id,
				hash,
				chunk,
				...(previous ? { previous } : {}),
			});
		}
	}
	return plan;
}
