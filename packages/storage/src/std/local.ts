import {
	InvalidStorageDeclaration,
	InvalidStorageKey,
	StorageTransportFailed,
} from "../exceptions";
import { storageOf } from "../storage";
import type { StorageWithUploads } from "../types";
import { sha256Hex } from "./sigv4";

/** What {@link localStorage} takes. */
export interface LocalStorageOptions {
	/**
	 * The directory the files go in, made when missing. Every key resolves
	 * inside it; it is not served by the application.
	 */
	readonly directory: string;
}

/** The part of `node:fs/promises` the backend uses, loaded on first use. */
interface Stats {
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}
interface FileHandle {
	writeFile(data: Uint8Array | string): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}
interface FsPromises {
	lstat(path: string): Promise<Stats>;
	realpath(path: string): Promise<string>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
	open(path: string, flags: string, mode?: number): Promise<FileHandle>;
	rename(from: string, to: string): Promise<void>;
	readFile(path: string): Promise<Uint8Array>;
	readFile(path: string, encoding: "utf8"): Promise<string>;
	unlink(path: string): Promise<void>;
}
interface Path {
	readonly sep: string;
	join(...parts: string[]): string;
	resolve(...parts: string[]): string;
}

const BACKEND = "local";
/** The directory of the content types, a name no key can have (it starts with a dot). */
const META = ".afora-meta";
/** The prefix of a file being written, a name no key can have. */
const TEMPORARY = ".afora-tmp-";

/** `node:fs/promises` and `node:path`, through `process.getBuiltinModule` (no import at load). */
function modules(): { fs: FsPromises; path: Path } {
	const process = (
		globalThis as {
			process?: { getBuiltinModule?: (id: string) => unknown };
		}
	).process;
	const fs = process?.getBuiltinModule?.("node:fs/promises") as
		| FsPromises
		| undefined;
	const path = process?.getBuiltinModule?.("node:path") as Path | undefined;
	if (fs === undefined || path === undefined) {
		throw new StorageTransportFailed({
			source: BACKEND,
			details: {
				backend: BACKEND,
				detail:
					"localStorage needs node:fs (Bun, or Node >= 22.3 with process.getBuiltinModule).",
			},
		});
	}
	return { fs, path };
}

const codeOf = (error: unknown): string | undefined => {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" ? code : undefined;
};

const leaves = (): never => {
	throw new InvalidStorageKey({
		source: BACKEND,
		details: {
			reason: "the key leaves the directory through a symbolic link.",
		},
	});
};

/**
 * The name on disk of a segment of a key. A key keeps its case, but the
 * disks of macOS and Windows do not tell `A.png` from `a.png`: each upper-case
 * letter is written as `_` and the letter in lower case, and `_` as `__`, so
 * two keys that differ only in case are two files everywhere (a name with no
 * upper-case letter and no `_` is unchanged). The mapping is one to one, and
 * a name it gives never starts with a dot.
 */
const nameOnDisk = (segment: string): string => {
	const name = segment.replace(/[A-Z_]/g, (char) =>
		char === "_" ? "__" : `_${char.toLowerCase()}`,
	);
	if (name.length > 255) {
		throw new InvalidStorageKey({
			source: BACKEND,
			details: {
				reason:
					"a segment is too long on disk (each upper-case letter and `_` takes two characters).",
			},
		});
	}
	return name;
};

/** The segments of `key` as names on disk: the directories, then the file. */
const pathOf = (key: string): { segments: string[]; name: string } => {
	const segments = key.split("/").map(nameOnDisk);
	const name = segments.pop() as string;
	return { segments, name };
};

/** A random name for a temporary file. */
const temporaryName = (): string =>
	`${TEMPORARY}${[...crypto.getRandomValues(new Uint8Array(12))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("")}`;

/**
 * A storage on a local directory, over `node:fs` loaded on first use
 * (through `process.getBuiltinModule`, never imported when the module
 * loads), for development and a single server. Each key resolves inside
 * `directory`: its segments become directories and a file, and a segment
 * that is a symbolic link to a place outside `directory` is refused with
 * `InvalidStorageKey` (one that stays inside is followed). A write goes to
 * a temporary file in the same directory, synced, then renamed over the
 * key, so a reader never sees half a file. The content type is kept beside
 * the files, in `.afora-meta`. `url` gives `undefined`: serve the files
 * from another origin, if at all. A failure of the disk throws
 * `StorageTransportFailed` with the error code (`EACCES`, `ENOSPC`).
 * Experimental: see the promotion condition in `docs/storage.md`.
 *
 * @throws {@link InvalidStorageDeclaration} for a directory that is not a
 * non-empty string.
 */
export function localStorage(options: LocalStorageOptions): StorageWithUploads {
	const directory = options?.directory;
	if (
		typeof directory !== "string" ||
		directory === "" ||
		directory.includes("\0")
	) {
		throw new InvalidStorageDeclaration({
			source: "localStorage",
			details: { reason: "The directory of localStorage is a path." },
		});
	}
	let rooted: Promise<string> | undefined;
	/** The real path of the directory, made when missing (once). */
	const rootOf = (): Promise<string> => {
		rooted ??= (async () => {
			const { fs, path } = modules();
			const absolute = path.resolve(directory);
			await fs.mkdir(absolute, { recursive: true });
			return fs.realpath(absolute);
		})();
		rooted.catch(() => {
			rooted = undefined;
		});
		return rooted;
	};
	const inside = (root: string, sep: string, real: string): boolean =>
		real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);

	/**
	 * The directory a file of `segments` goes in, and its real path, walked
	 * one segment at a time: a symbolic link is followed only when its real
	 * path stays inside the root. `create` makes the missing directories;
	 * without it, a missing one gives `undefined`.
	 */
	const directoryOf = async (
		segments: readonly string[],
		create: boolean,
	): Promise<string | undefined> => {
		const { fs, path } = modules();
		const root = await rootOf();
		let current = root;
		for (const segment of segments) {
			const next = path.join(current, segment);
			let stats: Stats | undefined;
			try {
				stats = await fs.lstat(next);
			} catch (error) {
				if (codeOf(error) !== "ENOENT") throw error;
			}
			if (stats === undefined) {
				if (!create) return undefined;
				try {
					await fs.mkdir(next);
				} catch (error) {
					if (codeOf(error) !== "EEXIST") throw error;
				}
				stats = await fs.lstat(next);
			}
			if (stats.isSymbolicLink()) {
				const real = await fs.realpath(next);
				if (!inside(root, path.sep, real)) leaves();
				current = real;
				stats = await fs.lstat(real);
			} else {
				current = next;
			}
			if (!stats.isDirectory()) {
				if (!create) return undefined;
				throw new InvalidStorageKey({
					source: BACKEND,
					details: {
						reason: "a segment of the key is a file, not a directory.",
					},
				});
			}
		}
		return current;
	};

	/** The real path of the file of `key`, or `undefined` when there is none. */
	const fileOf = async (key: string): Promise<string | undefined> => {
		const { fs, path } = modules();
		const { segments, name } = pathOf(key);
		const parent = await directoryOf(segments, false);
		if (parent === undefined) return undefined;
		const target = path.join(parent, name);
		let stats: Stats;
		try {
			stats = await fs.lstat(target);
		} catch (error) {
			if (codeOf(error) === "ENOENT") return undefined;
			throw error;
		}
		if (stats.isSymbolicLink()) {
			let real: string;
			try {
				real = await fs.realpath(target);
			} catch (error) {
				// A link to nothing: nothing is there.
				if (codeOf(error) === "ENOENT") return undefined;
				throw error;
			}
			if (!inside(await rootOf(), path.sep, real)) leaves();
			stats = await fs.lstat(real);
			return stats.isFile() ? real : undefined;
		}
		return stats.isFile() ? target : undefined;
	};

	/** Writes `data` to `target` through a temporary file in `parent`, synced, then renamed. */
	const writeAtomically = async (
		parent: string,
		target: string,
		data: Uint8Array | string,
	): Promise<void> => {
		const { fs, path } = modules();
		const temporary = path.join(parent, temporaryName());
		const handle = await fs.open(temporary, "wx", 0o644);
		try {
			try {
				await handle.writeFile(data);
				await handle.sync();
			} finally {
				await handle.close();
			}
		} catch (error) {
			// A disk that filled up or failed leaves no half-written temporary file.
			await fs.unlink(temporary).catch(() => {});
			throw error;
		}
		try {
			await fs.rename(temporary, target);
		} catch (error) {
			await fs.unlink(temporary).catch(() => {});
			throw error;
		}
	};

	/**
	 * The file of the content type of `key`, flat under `.afora-meta`. With
	 * `create`, the directory is made when missing; a `.afora-meta` that is
	 * a symbolic link or not a directory is refused, so nothing is written
	 * or read through it outside `directory`.
	 */
	const metaOf = async (
		key: string,
		create = false,
	): Promise<{ dir: string; file: string }> => {
		const { fs, path } = modules();
		const dir = path.join(await rootOf(), META);
		let stats: Stats | undefined;
		try {
			stats = await fs.lstat(dir);
		} catch (error) {
			if (codeOf(error) !== "ENOENT") throw error;
		}
		if (stats === undefined && create) {
			try {
				await fs.mkdir(dir);
			} catch (error) {
				if (codeOf(error) !== "EEXIST") throw error;
			}
			stats = await fs.lstat(dir);
		}
		if (stats !== undefined && !stats.isDirectory()) {
			throw new StorageTransportFailed({
				source: BACKEND,
				details: {
					backend: BACKEND,
					detail: `${META} is not a directory (a symbolic link is refused).`,
				},
			});
		}
		return { dir, file: path.join(dir, await sha256Hex(key)) };
	};

	const disk = <Value>(run: () => Promise<Value>): Promise<Value> =>
		run().catch((error: unknown) => {
			if (error instanceof InvalidStorageKey) throw error;
			if (error instanceof StorageTransportFailed) throw error;
			throw new StorageTransportFailed({
				source: BACKEND,
				details: { backend: BACKEND, detail: codeOf(error) ?? "EIO" },
			});
		});

	return storageOf({
		name: BACKEND,
		put: (key, body, contentType) =>
			disk(async () => {
				const { fs, path } = modules();
				const { segments, name } = pathOf(key);
				const bytes = new Uint8Array(await body.arrayBuffer());
				const parent = (await directoryOf(segments, true)) as string;
				const target = path.join(parent, name);
				try {
					const stats = await fs.lstat(target);
					if (stats.isSymbolicLink()) {
						// The rename replaces the link itself; refused when it points outside all the same.
						const real = await fs.realpath(target).catch(() => undefined);
						if (real !== undefined && !inside(await rootOf(), path.sep, real))
							leaves();
					} else if (stats.isDirectory()) {
						throw new InvalidStorageKey({
							source: BACKEND,
							details: { reason: "the key is a directory." },
						});
					}
				} catch (error) {
					if (codeOf(error) !== "ENOENT") throw error;
				}
				const meta = await metaOf(key, true);
				await writeAtomically(meta.dir, meta.file, contentType);
				await writeAtomically(parent, target, bytes);
			}),
		get: (key) =>
			disk(async () => {
				const { fs } = modules();
				const file = await fileOf(key);
				if (file === undefined) return undefined;
				let bytes: Uint8Array;
				try {
					bytes = await fs.readFile(file);
				} catch (error) {
					if (codeOf(error) === "ENOENT") return undefined;
					throw error;
				}
				const type = await fs
					.readFile((await metaOf(key)).file, "utf8")
					.catch(() => "application/octet-stream");
				return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
			}),
		delete: (key) =>
			disk(async () => {
				const { fs, path } = modules();
				const { segments, name } = pathOf(key);
				const parent = await directoryOf(segments, false);
				if (parent === undefined) return;
				const target = path.join(parent, name);
				try {
					const stats = await fs.lstat(target);
					if (stats.isDirectory()) return;
					// A link is removed itself, never what it points to.
					await fs.unlink(target);
				} catch (error) {
					if (codeOf(error) !== "ENOENT") throw error;
				}
				await fs.unlink((await metaOf(key)).file).catch(() => {});
			}),
		exists: (key) => disk(async () => (await fileOf(key)) !== undefined),
	});
}
