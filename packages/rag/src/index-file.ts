/**
 * The index on disk: its format, a write that is whole or not at all, and one
 * writer at a time. The files are given by the caller, so that nothing here
 * depends on a runtime.
 */
import { BrokenIndex, IndexLocked, UnknownIndexFormat } from "./exceptions";
import type { ChunkIndex, IndexEntry } from "./index-plan";

export interface IndexFiles {
	/** The text of the file, `undefined` when there is none. */
	read(path: string): Promise<string | undefined>;
	/** Writes the file, and the directories it is in. */
	write(path: string, text: string): Promise<void>;
	/** Replaces `to` by `from` in one step. */
	rename(from: string, to: string): Promise<void>;
	/** Writes a file that does not exist; `false` when it does. */
	create(path: string, text: string): Promise<boolean>;
	remove(path: string): Promise<void>;
	/** Whether the process of this id is running. */
	alive(pid: number): boolean;
}

export interface IndexLock {
	/** Says that the writer is still at work. */
	refresh(): Promise<void>;
	release(): Promise<void>;
}

/** A lock not refreshed for this long is taken to be left behind. */
const STALE_AFTER = 10 * 60_000;

/** A vector as base64 of its numbers in 32 bits, little-endian. */
function encodeVector(vector: readonly number[]): string {
	const bytes = new Uint8Array(vector.length * 4);
	const view = new DataView(bytes.buffer);
	for (const [at, value] of vector.entries()) {
		view.setFloat32(at * 4, value, true);
	}
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function decodeVector(encoded: string, dimensions: number): number[] {
	const binary = atob(encoded);
	if (binary.length !== dimensions * 4) {
		throw new Error("a vector of another length");
	}
	const view = new DataView(
		Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer,
	);
	return Array.from({ length: dimensions }, (_, at) =>
		view.getFloat32(at * 4, true),
	);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function entryOf(value: unknown, dimensions: unknown): IndexEntry {
	const entry = value as Record<string, unknown>;
	const chunk = isObject(value) ? entry.chunk : undefined;
	if (
		!isObject(chunk) ||
		typeof entry.id !== "string" ||
		typeof entry.hash !== "string" ||
		!["id", "kind", "name", "text"].every(
			(key) => typeof chunk[key] === "string",
		) ||
		!Array.isArray(chunk.refs)
	) {
		throw new Error("an entry that is not one");
	}
	const { vector, ...rest } = entry;
	return {
		...(rest as unknown as IndexEntry),
		...(vector === undefined
			? {}
			: { vector: decodeVector(String(vector), Number(dimensions)) }),
	};
}

function parseIndex(text: string): ChunkIndex {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new BrokenIndex({
			source: "indexFile",
			details: { reason: "it is not JSON" },
		});
	}
	if (isObject(value) && "format" in value && value.format !== 1) {
		throw new UnknownIndexFormat({
			source: "indexFile",
			details: { format: value.format },
		});
	}
	try {
		if (!isObject(value) || !Array.isArray(value.chunks)) {
			throw new Error("it has no chunks");
		}
		return {
			...(value as unknown as ChunkIndex),
			chunks: value.chunks.map((entry) => entryOf(entry, value.dimensions)),
		};
	} catch (error) {
		throw new BrokenIndex({
			source: "indexFile",
			details: { reason: (error as Error).message },
		});
	}
}

const serializeIndex = (index: ChunkIndex): string =>
	`${JSON.stringify({
		...index,
		chunks: index.chunks.map(({ vector, ...entry }) => ({
			...entry,
			...(vector ? { vector: encodeVector(vector) } : {}),
		})),
	})}\n`;

/** Who holds a lock; `undefined` for a lock that says nothing. */
function holderOf(text: string): { pid: number; at: number } | undefined {
	try {
		const { pid, at } = JSON.parse(text) as { pid: unknown; at: unknown };
		return typeof pid === "number" && typeof at === "number"
			? { pid, at }
			: undefined;
	} catch {
		return undefined;
	}
}

/** The index file at `path`, written by the process `pid`. */
export function indexFileOf(
	files: IndexFiles,
	{
		path,
		pid,
		now = Date.now,
	}: {
		readonly path: string;
		readonly pid: number;
		readonly now?: () => number;
	},
) {
	const lockPath = `${path}.lock`;
	const held = () => JSON.stringify({ pid, at: now() });
	const mine = async (): Promise<boolean> =>
		holderOf((await files.read(lockPath)) ?? "")?.pid === pid;
	const locked = (holder: { pid: number } | undefined) =>
		new IndexLocked({ source: "indexFile", details: { pid: holder?.pid } });

	return {
		/** The index, `undefined` when there is no file. */
		async read(): Promise<ChunkIndex | undefined> {
			const text = await files.read(path);
			return text === undefined ? undefined : parseIndex(text);
		},
		/** Writes a temporary file and renames it over the index. */
		async write(index: ChunkIndex): Promise<void> {
			const temporary = `${path}.${pid}.tmp`;
			await files.write(temporary, serializeIndex(index));
			await files.rename(temporary, path);
		},
		/** Takes the lock, over one left behind; `IndexLocked` when it is held. */
		async lock(): Promise<IndexLock> {
			if (!(await files.create(lockPath, held()))) {
				const holder = holderOf((await files.read(lockPath)) ?? "");
				const stale =
					!holder ||
					!files.alive(holder.pid) ||
					now() - holder.at > STALE_AFTER;
				if (!stale) throw locked(holder);
				await files.remove(lockPath);
				if (!(await files.create(lockPath, held()))) throw locked(undefined);
			}
			return {
				async refresh() {
					if (await mine()) await files.write(lockPath, held());
				},
				async release() {
					if (await mine()) await files.remove(lockPath);
				},
			};
		},
	};
}
