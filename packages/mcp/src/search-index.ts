/**
 * The indexes of `afora_search` under `.afora/rag` of the project, in the
 * format of `afora rag index`: `index.json` for the project and one file for
 * the docs of each version of this package. Nothing outside the project is
 * read or written.
 */
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { confinePath } from "@afora/codegen";
import {
	applyIndex,
	type Chunk,
	type ChunkIndex,
	type Embedder,
	type IndexFiles,
	indexFileOf,
	inMemoryVectorStore,
	planIndex,
	type VectorStore,
} from "@afora/rag/experimental";
import {
	anotherEmbedder,
	Fallback,
	type Retrieval,
	stillBuilding,
	within,
} from "./search-models";
import type { Project } from "./spec-file";
import { checkCancelled } from "./turns";

/**
 * The embedder and the store with a time for each call, and the signal of the
 * request: neither is trusted to settle.
 */
export function boundedModels(
	{ callMs }: Retrieval,
	signal: AbortSignal | undefined,
	embedder: Embedder,
	store: VectorStore | undefined,
): { embedder: Embedder; store: VectorStore | undefined } {
	const held = <Value>(work: Value | PromiseLike<Value>, what: string) =>
		within(work, callMs, `The ${what} did not answer in time.`, signal);
	const stored = <Value>(work: Promise<Value>) => held(work, "vector store");
	return {
		embedder: {
			name: embedder.name,
			dimensions: embedder.dimensions,
			embed: (texts, options) =>
				held(embedder.embed(texts, options), "embedder"),
		},
		store: store && {
			identity: () => stored(store.identity()),
			claim: (identity) => stored(store.claim(identity)),
			upsert: (items) => stored(store.upsert(items)),
			search: (vector, options) => stored(store.search(vector, options)),
			remove: (ids) => stored(store.remove(ids)),
			clear: () => stored(store.clear()),
			...(store.ids
				? {
						ids: (options) =>
							stored(
								(store.ids as NonNullable<VectorStore["ids"]>).call(
									store,
									options,
								),
							),
					}
				: {}),
		},
	};
}

/** The name of the index of the docs: that of the version of this package. */
export async function docsIndexName(): Promise<string> {
	const { version } = JSON.parse(
		await readFile(new URL("../package.json", import.meta.url), "utf8"),
	) as { version: string };
	return `docs-${version.replace(/[^0-9A-Za-z.+-]/g, "_")}.json`;
}

/** The files of an index, each held to the rules of every write of the server. */
function filesIn(root: string): IndexFiles {
	/** The path, refused when it is a link or leads out through one. */
	const held = async (path: string): Promise<string> => {
		const confined = await confinePath(root, relative(root, path));
		if (!confined.ok) {
			throw new Fallback(
				"A file of .afora/rag is a link or leads out of the project: no index is read or written.",
			);
		}
		return confined.absolute;
	};
	/** A new file: what is there is removed, and no link is followed. */
	const fresh = async (path: string, text: string) => {
		const absolute = await held(path);
		await mkdir(dirname(absolute), { recursive: true });
		await rm(absolute, { force: true });
		await writeFile(absolute, text, { flag: "wx" });
	};
	return {
		async read(path) {
			const absolute = await held(path);
			try {
				return await readFile(absolute, "utf8");
			} catch (error) {
				const { code } = error as NodeJS.ErrnoException;
				// ENOTDIR: a parent is a file, which the write then tells
				if (code === "ENOENT" || code === "ENOTDIR") return undefined;
				throw error;
			}
		},
		write: fresh,
		rename: async (from, to) => rename(await held(from), await held(to)),
		async create(path, text) {
			const filled = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
			await fresh(filled, text);
			try {
				await link(await held(filled), await held(path));
				return true;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
				throw error;
			} finally {
				await rm(await held(filled), { force: true });
			}
		},
		remove: async (path) => rm(await held(path), { force: true }),
		alive: (pid) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch (error) {
				return (error as NodeJS.ErrnoException).code === "EPERM";
			}
		},
	};
}

interface Indexed {
	/** The file, under `.afora/rag`. */
	readonly name: string;
	/** Every chunk the index is of. */
	readonly chunks: readonly Chunk[];
	readonly embedder: Embedder;
	/** Holds the vectors in place of the file. */
	readonly external?: VectorStore;
	/** When to stop building, with one batch done at least. */
	readonly deadline: number;
	/** `false` leaves the index as it is, and searches what it has of the chunks. */
	readonly write: boolean;
}

/**
 * The store with the vectors of `chunks`, and how many it has of them: the
 * index is brought up to date, a broken one built again, and only what is new
 * or changed is embedded. Throws
 * when it cannot be used; an index of another embedder, or of a format this
 * version does not know, is left as it is.
 */
export async function vectorsOf(
	project: Project,
	retrieval: Retrieval,
	{ name, chunks, embedder, external, write, deadline }: Indexed,
): Promise<{ store: VectorStore; held: number }> {
	checkCancelled(project);
	const file = indexFileOf(filesIn(project.root), {
		path: join(project.root, ".afora", "rag", name),
		pid: process.pid,
	});
	const identity = {
		embedder: embedder.name,
		dimensions: embedder.dimensions,
	};
	const another = (of: { embedder?: string; dimensions?: number }) =>
		of.embedder !== identity.embedder || of.dimensions !== identity.dimensions;

	const planned = async () => {
		let index: ChunkIndex | undefined;
		try {
			index = await file.read();
		} catch (error) {
			// built again from the chunks
			if ((error as Error).name !== "BrokenIndex") throw error;
		}
		if (index?.embedder && another(index)) throw anotherEmbedder();
		if (index?.store && !external) {
			throw new Fallback(
				"The vectors of the index are in a vector store: start the server with --vector-store.",
			);
		}
		if (external) {
			const held = await external.identity();
			if (held && another(held)) throw anotherEmbedder();
			// a store that lost everything is filled from the start
			if (!held) index = undefined;
		}
		return planIndex({
			chunks,
			index,
			embedder,
			external: external !== undefined,
		});
	};

	let batches = 0;
	/** The embedder, refusing a batch past the deadline: the ones before are saved. */
	const hurried: Embedder = {
		name: identity.embedder,
		dimensions: identity.dimensions,
		embed: async (texts, options) => {
			if (batches++ > 0 && Date.now() >= deadline) {
				throw stillBuilding();
			}
			return embedder.embed(texts, options);
		},
	};

	// an index that needs nothing is read without waiting for who writes
	const before = await planned();
	let entries = before.keep;
	if (write && before.embed.length + before.remove.length > 0) {
		entries = await retrieval.inTurn(name, deadline, async () => {
			checkCancelled(project);
			const lock = await file.lock();
			try {
				// another may have written it while the lock was not held
				const applied = await applyIndex(await planned(), {
					embedder: hurried,
					store: external,
					save: async (next) => {
						await lock.refresh();
						await file.write(next);
						checkCancelled(project);
					},
				});
				return applied.chunks;
			} finally {
				await lock.release();
			}
		});
	}
	if (external) return { store: external, held: entries.length };
	const memory = inMemoryVectorStore();
	await memory.claim(identity);
	await memory.upsert(
		entries.flatMap(({ id, vector }) =>
			vector ? [{ id, vector, metadata: {} }] : [],
		),
	);
	return { store: memory, held: entries.length };
}

/** The search of several stores of one embedder as one; nothing is written through it. */
export function mergedStore(
	stores: readonly VectorStore[],
	{ name, dimensions }: Embedder,
): VectorStore {
	const readOnly = async (): Promise<never> => {
		throw new Error("the stores of a search are only searched");
	};
	return {
		identity: async () => ({ embedder: name, dimensions }),
		async search(vector, options) {
			const found = await Promise.all(
				stores.map((store) => store.search(vector, options)),
			);
			return found
				.flat()
				.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
				.slice(0, options.limit);
		},
		claim: readOnly,
		upsert: readOnly,
		remove: readOnly,
		clear: readOnly,
	};
}
