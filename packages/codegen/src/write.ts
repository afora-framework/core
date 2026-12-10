import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { isInside as inside, inTooling } from "./boundary";
import { BANNER, type GeneratedFile } from "./generate";
import {
	GENERATED_FILES,
	SCHEMA_FILES,
	USE_CASE_FILE_SUFFIX,
} from "./use-case-files";

/** A file `writeGenerated` would not touch, and why. */
export interface RefusedFile {
	readonly path: string;
	readonly reason: string;
}

export interface WriteResult {
	readonly written: readonly string[];
	readonly unchanged: readonly string[];
	/** Generated files of an earlier run that the spec no longer produces. */
	readonly removed: readonly string[];
	/** When not empty, nothing was written. */
	readonly refused: readonly RefusedFile[];
}

export interface WriteOptions {
	/** Compute the result without touching the disk. */
	readonly dryRun?: boolean;
}

const exists = (path: string) =>
	lstat(path).then(
		(stats) => stats,
		() => undefined,
	);

/** The real path of the deepest part of `path` that exists, with the rest appended. */
async function realWithin(path: string): Promise<string> {
	let existing = path;
	const rest: string[] = [];
	while (!(await exists(existing))) {
		rest.unshift(existing.slice(dirname(existing).length + 1));
		const parent = dirname(existing);
		if (parent === existing) break;
		existing = parent;
	}
	return resolve(await realpath(existing), ...rest);
}

/**
 * Where `path` is under `root`, if it is safe to write there: inside the
 * directory (no `..`, not absolute outside it), not through a symlink that
 * leaves it, not a symlink itself, and not in `node_modules` or `.git`
 * (however a case-insensitive file system spells them, or through a link).
 */
export async function confinePath(
	root: string,
	path: string,
): Promise<
	| { readonly ok: true; readonly absolute: string }
	| { readonly ok: false; readonly reason: string }
> {
	const base = resolve(root);
	const realBase = await realpath(base);
	const absolute = resolve(base, path);
	if (!inside(base, absolute)) {
		return { ok: false, reason: "outside the project directory" };
	}
	let real: string;
	try {
		real = await realWithin(absolute);
	} catch {
		// A link that leads nowhere: what it would resolve to is unknown.
		return {
			ok: false,
			reason: "is a symbolic link that leads to nothing (dangling)",
		};
	}
	if (!inside(realBase, real)) {
		return { ok: false, reason: "resolves outside the project (symlink)" };
	}
	if (
		inTooling(relative(base, absolute)) ||
		inTooling(relative(realBase, real))
	) {
		return { ok: false, reason: "inside node_modules or .git" };
	}
	if ((await exists(absolute))?.isSymbolicLink()) {
		return { ok: false, reason: "is a symbolic link" };
	}
	return { ok: true, absolute };
}

/** Whether `text` starts with the banner of generated files. */
export function isGenerated(text: string): boolean {
	return text.split(/\r?\n/, 1)[0] === BANNER;
}

/**
 * Writes `files` under `root` (a project directory), and removes the
 * generated files of the same directory that `files` no longer has. It only
 * touches paths inside `root` (no `..`, no symlink out of it) and only
 * overwrites or removes files that carry the banner; if any file is refused
 * it writes nothing.
 */
export async function writeGenerated(
	root: string,
	files: readonly GeneratedFile[],
	options: WriteOptions = {},
): Promise<WriteResult> {
	const refused: RefusedFile[] = [];
	const plan: { file: GeneratedFile; absolute: string; same: boolean }[] = [];
	const check = async (
		path: string,
		report = true,
	): Promise<string | undefined> => {
		const confined = await confinePath(root, path);
		if (confined.ok) return confined.absolute;
		if (report) refused.push({ path, reason: confined.reason });
		return undefined;
	};

	for (const file of files) {
		const absolute = await check(file.path);
		if (!absolute) continue;
		const stats = await exists(absolute);
		let same = false;
		if (stats) {
			if (!stats.isFile()) {
				refused.push({ path: file.path, reason: "is not a regular file" });
				continue;
			}
			const current = await readFile(absolute, "utf8");
			if (!isGenerated(current)) {
				refused.push({
					path: file.path,
					reason: `${basename(file.path)} exists and does not start with the generated banner ("${BANNER}"), so it is hand-written and not overwritten; rename it (and the imports of it), or rename the declaration the generator names this file after`,
				});
				continue;
			}
			same = current === file.contents;
		}
		plan.push({ file, absolute, same });
	}

	const orphans: { path: string; absolute: string }[] = [];
	const dirs = new Set(files.map((file) => dirname(file.path)));
	const kept = new Set(files.map((file) => file.path));
	// The services of the remotes live in `remotes/` beside the application.
	const remoteDirs = new Set<string>();
	for (const dir of dirs) {
		const app = dir === "." ? "application.ts" : `${dir}/application.ts`;
		if (kept.has(app))
			remoteDirs.add(dir === "." ? "remotes" : `${dir}/remotes`);
	}
	for (const dir of remoteDirs) {
		const dirAbsolute = await check(dir, false);
		const listed = dirAbsolute
			? await readdir(dirAbsolute).catch(() => [] as string[])
			: [];
		for (const name of listed.filter((name) => name.endsWith(".ts")).sort()) {
			const path = `${dir}/${name}`;
			if (kept.has(path)) continue;
			const absolute = await check(path, false);
			if (!absolute) continue;
			const stats = await exists(absolute);
			if (!stats?.isFile()) continue;
			if (isGenerated(await readFile(absolute, "utf8"))) {
				orphans.push({ path, absolute });
			}
		}
	}
	for (const dir of dirs) {
		// The fixed files, and the file of each use case a hand-written class needs.
		const dirAbsolute = await check(dir, false);
		const listed = dirAbsolute
			? await readdir(dirAbsolute).catch(() => [] as string[])
			: [];
		const names = [
			...GENERATED_FILES,
			...SCHEMA_FILES,
			...listed.filter((name) => name.endsWith(USE_CASE_FILE_SUFFIX)).sort(),
		];
		for (const name of names) {
			const path = dir === "." ? name : `${dir}/${name}`;
			if (kept.has(path)) continue;
			const absolute = await check(path, false);
			if (!absolute) continue;
			const stats = await exists(absolute);
			if (!stats?.isFile()) continue;
			if (isGenerated(await readFile(absolute, "utf8"))) {
				orphans.push({ path, absolute });
			}
		}
	}

	if (refused.length > 0) {
		return { written: [], unchanged: [], removed: [], refused };
	}
	const written = plan.filter((entry) => !entry.same).map((e) => e.file.path);
	const unchanged = plan.filter((entry) => entry.same).map((e) => e.file.path);
	if (!options.dryRun) {
		for (const { file, absolute, same } of plan) {
			if (same) continue;
			await mkdir(dirname(absolute), { recursive: true });
			await writeFile(absolute, file.contents, "utf8");
		}
		for (const { absolute } of orphans) await rm(absolute);
	}
	return {
		written,
		unchanged,
		removed: orphans.map((orphan) => orphan.path),
		refused: [],
	};
}
