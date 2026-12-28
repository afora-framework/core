/** How the rows of an entity are kept in a vector store. */

import { InvalidVector } from "./exceptions";
import type { Embedder, Metadata, VectorStore } from "./types";

/** The longest text of a chunk. */
const CHUNK_SIZE = 2000;
/** The most chunks of one row: what is past them is not indexed. */
const MAX_CHUNKS = 64;

/** Which keys of an entity are indexed, and under what names. */
export interface IndexedEntity {
	readonly entity: string;
	readonly text: readonly string[];
	readonly filters: readonly string[];
	/** The key that holds the owner of a row. */
	readonly owner?: string;
}

/** The services an index is written with. */
export interface IndexServices {
	readonly embedder: Embedder;
	readonly store: VectorStore;
}

/** A row, as its repository gives it. */
type Row = Readonly<Record<string, unknown>> & { readonly id: string };

/** What indexing reads of a repository. */
export interface Rows {
	findById(id: string): Promise<object | undefined | null>;
}

/** `text` in parts of at most `CHUNK_SIZE`, cut between paragraphs where it can be. */
function splitText(text: string): string[] {
	const parts: string[] = [];
	let part = "";
	for (let paragraph of text.split(/\n\s*\n/)) {
		paragraph = paragraph.trim();
		if (paragraph === "") continue;
		if (part !== "" && part.length + paragraph.length + 2 > CHUNK_SIZE) {
			parts.push(part);
			part = "";
		}
		while (paragraph.length > CHUNK_SIZE) {
			// not between the two halves of a character
			const high = paragraph.charCodeAt(CHUNK_SIZE - 1);
			const at = high >= 0xd800 && high < 0xdc00 ? CHUNK_SIZE - 1 : CHUNK_SIZE;
			parts.push(paragraph.slice(0, at));
			paragraph = paragraph.slice(at);
		}
		part = part === "" ? paragraph : `${part}\n\n${paragraph}`;
	}
	if (part !== "") parts.push(part);
	return parts;
}

const chunkId = (entity: string, id: string, at: number) =>
	`${entity}:${id}:${at}`;

/** The chunks of a row: their texts and the metadata all of them have. */
function chunksOfRow(
	row: Row | undefined,
	{ entity, text, filters, owner }: IndexedEntity,
): { texts: string[]; metadata: Metadata } {
	if (!row) return { texts: [], metadata: {} };
	const written = text.flatMap((key) =>
		typeof row[key] === "string" && row[key] !== ""
			? [`${key}: ${row[key]}`]
			: [],
	);
	const values = [
		...filters.map((key) => [key, row[key]] as const),
		...(owner ? [["owner", row[owner]] as const] : []),
	];
	const metadata = Object.fromEntries(
		[["entity", entity] as const, ["row", row.id] as const, ...values].filter(
			([, value]) =>
				typeof value === "string" ||
				typeof value === "number" ||
				typeof value === "boolean",
		),
	) as Metadata;
	return {
		texts: splitText(written.join("\n\n")).slice(0, MAX_CHUNKS),
		metadata,
	};
}

/**
 * Makes the store hold what the row of `id` is now: its chunks, or nothing
 * when it is not found. The row is read, never taken from an event, and read
 * again after the store was written, so that what runs at the same time or out
 * of order cannot leave it behind. Gives the number of chunks.
 */
export async function indexRow(
	rows: Rows,
	id: string,
	{ embedder, store }: IndexServices,
	indexed: IndexedEntity,
): Promise<number> {
	const read = async () =>
		chunksOfRow(
			((await rows.findById(id)) ?? undefined) as Row | undefined,
			indexed,
		);
	let found = await read();
	for (let round = 0; round < 5; round++) {
		const { texts, metadata } = found;
		if (texts.length > 0) {
			await store.claim({
				embedder: embedder.name,
				dimensions: embedder.dimensions,
			});
			const vectors = await embedder.embed(texts);
			if (
				vectors.length !== texts.length ||
				vectors.some((vector) => vector.length !== embedder.dimensions)
			) {
				throw new InvalidVector({
					source: "retrievable",
					details: {
						reason: `expected ${texts.length} of ${embedder.dimensions} numbers from the embedder`,
					},
				});
			}
			await store.upsert(
				vectors.map((vector, at) => ({
					id: chunkId(indexed.entity, id, at),
					vector,
					metadata,
				})),
			);
		}
		// the tail a longer text left
		await store.remove(
			Array.from({ length: MAX_CHUNKS - texts.length }, (_, at) =>
				chunkId(indexed.entity, id, texts.length + at),
			),
		);
		found = await read();
		if (JSON.stringify(found) === JSON.stringify({ texts, metadata })) {
			return texts.length;
		}
	}
	// the delivery is tried again
	throw new Error(`The row "${id}" kept changing while it was indexed.`);
}

/**
 * Removes the chunks whose row is gone, of those the store gives for one
 * vector: at most 1,000 at a time, again while some were removed.
 */
export async function pruneRows(
	rows: Rows,
	services: IndexServices,
	indexed: IndexedEntity,
): Promise<void> {
	const identity = await services.store.identity();
	if (!identity) return;
	const probe = Array.from({ length: identity.dimensions }, (_, at) =>
		at === 0 ? 1 : 0,
	);
	const seen = new Set<string>();
	for (let round = 0; round < 10; round++) {
		const hits = await services.store.search(probe, {
			limit: 1000,
			filter: { entity: indexed.entity },
		});
		let removed = false;
		for (const { metadata } of hits) {
			const id = String(metadata.row);
			if (seen.has(id)) continue;
			seen.add(id);
			if (await rows.findById(id)) continue;
			await indexRow(rows, id, services, indexed);
			removed = true;
		}
		if (!removed) return;
	}
}
