export type MetadataValue = string | number | boolean;

/** What is known of a chunk besides its text, and what a search filters by. */
export type Metadata = Readonly<
	Record<string, MetadataValue | readonly string[]>
>;

/**
 * Equality on metadata: every key must match, and a key that is missing
 * matches nothing. Against a list, the value matches when the list contains it.
 */
export type Filter = Readonly<Record<string, MetadataValue>>;

/** Turns texts into vectors, one per text and in the same order. */
export interface Embedder {
	/** The model id, stored with the index. */
	readonly name: string;
	readonly dimensions: number;
	/**
	 * One vector per text, in order. `as` says whether the texts are asked
	 * (`"query"`) or indexed (`"document"`, when left out), for a model that
	 * tells them apart; an embedder may ignore it.
	 */
	embed(
		texts: readonly string[],
		options?: { readonly as?: "query" | "document" },
	): Promise<number[][]>;
}

/** Which embedder the vectors of an index came from. */
export interface IndexIdentity {
	embedder: string;
	dimensions: number;
}

/** A match of a vector store. */
export interface Hit {
	id: string;
	/** A similarity, not a distance: the higher, the closer. */
	score: number;
	metadata: Metadata;
}

export interface VectorStore {
	/** `undefined` while the index is empty and was never claimed. */
	identity(): Promise<IndexIdentity | undefined>;
	/**
	 * The first writer sets the identity; the same one again changes nothing,
	 * and another one throws `EmbedderMismatch`.
	 */
	claim(identity: IndexIdentity): Promise<void>;
	upsert(
		items: readonly { id: string; vector: number[]; metadata: Metadata }[],
	): Promise<void>;
	/**
	 * The nearest items that pass the filter, best first; items of equal score
	 * in the order of their ids. A store takes a `limit` up to 1,000, and gives
	 * fewer than `limit` only when no more items pass the filter.
	 */
	search(
		vector: number[],
		options: { limit: number; filter?: Filter },
	): Promise<Hit[]>;
	remove(ids: readonly string[]): Promise<void>;
	/**
	 * The ids of the items that pass `filter`, of every item without one, in an
	 * order that does not change, up to `limit`; with `after`, those past that
	 * id. A store takes a `limit` up to 1,000, and gives fewer than `limit` only
	 * when no more are left: a short page is taken as the last one. The order is
	 * by the id alone, so that what is written or removed meanwhile moves no
	 * other id. A store that cannot list leaves it out.
	 */
	ids?(options: {
		filter?: Filter;
		after?: string;
		limit: number;
	}): Promise<string[]>;
	/** Removes everything, the identity too. */
	clear(): Promise<void>;
}

/** A piece of text that can be retrieved. */
export interface Chunk {
	/** Stable: `<kind>:<name>`, and `#<section>` for a part of a long one. */
	id: string;
	/** What was declared: `entity`, `useCase` and the like. */
	kind: string;
	/** The name of the declaration. */
	name: string;
	/** What a reader needs, in lines of `key: value`. */
	text: string;
	/** The ids of the chunks this one refers to. */
	refs: readonly string[];
	/** Where it was declared, when that is known. */
	source?: { file: string; line?: number };
	/** What a filter is matched against, besides `kind` and `name`. */
	metadata?: Metadata;
}

/** A hit with its chunk, and whether it matched or was referred to. */
export interface RetrievedHit extends Hit {
	chunk: Chunk;
	via: "match" | "ref";
}

export interface Reranker {
	rerank(query: string, hits: readonly RetrievedHit[]): Promise<RetrievedHit[]>;
}

export interface Retriever {
	retrieve(
		query: string,
		options?: { limit?: number; filter?: Filter },
	): Promise<RetrievedHit[]>;
}
