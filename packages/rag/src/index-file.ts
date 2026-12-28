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
	/** Replaces `to` by `from` in one step; rejects when `from` is not there. */
	rename(from: string, to: string): Promise<void>;
	/**
	 * Writes a file that does not exist, whole from the moment it is there;
	 * `false` when it exists.
	 */
	create(path: string, text: string): Promise<boolean>;
	remove(path: string): Promise<void>;
	/** Whether the process of this id is running. */
	alive(pid: number): boolean;
}

export interface IndexLock {
	/**
	 * Says that the writer is still at work; `IndexLocked` when the lock was
	 * taken over, and the writer must stop.
	 */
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
	return Array.from({ length: dimensions }, (_, at) => {
		const value = view.getFloat32(at * 4, true);
		if (!Number.isFinite(value)) {
			throw new Error("a vector with a number that is not finite");
		}
		return value;
	});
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
	if (isObject(value) && value.format !== undefined && value.format !== 1) {
		throw new UnknownIndexFormat({
			source: "indexFile",
			details: { format: value.format },
		});
	}
	try {
		if (
			!isObject(value) ||
			value.format !== 1 ||
			!Array.isArray(value.chunks)
		) {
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
	let writes = 0;
	const held = () => JSON.stringify({ pid, at: now() });
	const holder = async () =>
		holderOf((await files.read(lockPath)) ?? "") ?? undefined;
	const locked = (by: { pid: number } | undefined) =>
		new IndexLocked({ source: "indexFile", details: { pid: by?.pid } });

	/**
	 * Removes a lock left behind. It is renamed away, which only one can do,
	 * and put back when it turns out to be one taken meanwhile.
	 */
	async function takeOver(): Promise<void> {
		const text = await files.read(lockPath);
		if (text === undefined) return;
		const by = holderOf(text);
		const stale = !by || !files.alive(by.pid) || now() - by.at > STALE_AFTER;
		if (!stale) throw locked(by);
		const aside = `${lockPath}.${pid}.stale`;
		try {
			await files.rename(lockPath, aside);
		} catch {
			throw locked(undefined);
		}
		const moved = (await files.read(aside)) ?? "";
		if (moved !== text) await files.create(lockPath, moved);
		await files.remove(aside);
		if (moved !== text) throw locked(holderOf(moved));
	}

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
				await takeOver();
				if (!(await files.create(lockPath, held()))) {
					throw locked(await holder());
				}
			}
			const own = await holder();
			if (own?.pid !== pid) throw locked(own);
			return {
				async refresh() {
					const by = await holder();
					if (by?.pid !== pid) throw locked(by);
					const temporary = `${lockPath}.${pid}.${++writes}.tmp`;
					await files.write(temporary, held());
					await files.rename(temporary, lockPath);
				},
				async release() {
					if ((await holder())?.pid === pid) await files.remove(lockPath);
				},
			};
		},
	};
}
