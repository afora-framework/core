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
	/** The key that holds the tenant of a row, in a repository with a `scope`. */
	readonly tenant?: string;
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

/**
 * What the ids of the chunks of an entity start with. In a repository with a
 * `scope` the tenant is part of it, so that two rows of one id in two tenants
 * have chunks of their own.
 */
const prefixOf = (entity: string, tenant: unknown): string =>
	tenant === undefined
		? `${entity}:`
		: `${entity}:${encodeURIComponent(String(tenant))}:`;

/** The chunks of a row: their texts and the metadata all of them have. */
function chunksOfRow(
	row: Row | undefined,
	{ entity, text, filters, owner, tenant }: IndexedEntity,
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
		...(tenant ? [["tenant", row[tenant]] as const] : []),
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
 * of order cannot leave it behind. `tenant` is that of the call, in a
 * repository with a `scope`. Gives the number of chunks.
 */
export async function indexRow(
	rows: Rows,
	id: string,
	{ embedder, store }: IndexServices,
	indexed: IndexedEntity,
	tenant?: unknown,
): Promise<number> {
	const chunkId = (at: number) =>
		`${prefixOf(indexed.entity, tenant)}${id}:${at}`;
	const read = async () =>
		chunksOfRow(
			((await rows.findById(id)) ?? undefined) as Row | undefined,
			indexed,
		);
	let found = await read();
	for (let round = 0; round < 3; round++) {
		const { texts, metadata } = found;
		if (texts.length > 0) {
			await store.claim({
				embedder: embedder.name,
				dimensions: embedder.dimensions,
			});
			const vectors = await embedder.embed(texts, { as: "document" });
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
					id: chunkId(at),
					vector,
					metadata,
				})),
			);
		}
		// the tail a longer text left
		await store.remove(
			Array.from({ length: MAX_CHUNKS - texts.length }, (_, at) =>
				chunkId(texts.length + at),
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
 * Removes the chunks whose row is gone, those of `tenant` alone when there is
 * one. With `ids` of the store, all of them; without it, those among the
 * 1,000 the store gives for one vector, again while some were removed.
 */
export async function pruneRows(
	rows: Rows,
	services: IndexServices,
	indexed: IndexedEntity,
	tenant?: unknown,
): Promise<void> {
	const { store } = services;
	const identity = await store.identity();
	if (!identity) return;
	const filter = {
		entity: indexed.entity,
		...(tenant === undefined ? {} : { tenant: tenant as string }),
	};
	const known = new Map<string, boolean>();
	const exists = async (id: string) => {
		let found = known.get(id);
		if (found === undefined) {
			found = Boolean(await rows.findById(id));
			known.set(id, found);
		}
		return found;
	};
	if (store.ids) {
		const prefix = prefixOf(indexed.entity, tenant);
		let after: string | undefined;
		for (;;) {
			const page = await store.ids({
				filter,
				limit: 1000,
				...(after === undefined ? {} : { after }),
			});
			const gone = new Set<string>();
			for (const chunk of page) {
				if (!chunk.startsWith(prefix)) continue;
				const id = chunk.slice(prefix.length, chunk.lastIndexOf(":"));
				if (!(await exists(id))) gone.add(id);
			}
			// reads each row again: one made again meanwhile keeps its chunks
			for (const id of gone) {
				await indexRow(rows, id, services, indexed, tenant);
			}
			if (page.length < 1000) return;
			after = page.at(-1);
		}
	}
	const probe = Array.from({ length: identity.dimensions }, (_, at) =>
		at === 0 ? 1 : 0,
	);
	for (let round = 0; round < 10; round++) {
		const hits = await store.search(probe, { limit: 1000, filter });
		let removed = false;
		for (const { metadata } of hits) {
			const id = String(metadata.row);
			if (known.has(id) || (await exists(id))) continue;
			await indexRow(rows, id, services, indexed, tenant);
			removed = true;
		}
		if (!removed) return;
	}
}
