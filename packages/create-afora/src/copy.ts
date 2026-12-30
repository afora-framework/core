import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { RENAMED } from "./templates";

/** A file of a template: its path in the template and in the project, with `/`. */
export interface TemplateFile {
	readonly from: string;
	readonly to: string;
}

/** Why a target cannot be written into. */
export class Refusal extends Error {
	override readonly name = "Refusal";
}

const MAX_LISTED = 10;

/**
 * Whether create-afora may write into `target`: it may when nothing is
 * there (it makes the directory) or when an empty directory is. A symbolic
 * link (to a directory or not), a file, or a directory with anything in it
 * (a symbolic link included) is a `Refusal` naming what is there. Gives
 * whether the directory exists.
 */
export async function checkTarget(target: string): Promise<boolean> {
	let stat: Awaited<ReturnType<typeof lstat>>;
	try {
		stat = await lstat(target);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
	if (stat.isSymbolicLink())
		throw new Refusal(
			`${target} is a symbolic link: create-afora writes only into a new or empty directory, and never through a link.`,
		);
	if (!stat.isDirectory())
		throw new Refusal(`${target} exists and is not a directory.`);
	const entries = await readdir(target, { withFileTypes: true });
	if (entries.length === 0) return true;
	const names = entries
		.map((entry) =>
			entry.isSymbolicLink() ? `${entry.name} (symbolic link)` : entry.name,
		)
		.sort();
	const shown = names.slice(0, MAX_LISTED);
	const more =
		names.length > MAX_LISTED ? `, and ${names.length - MAX_LISTED} more` : "";
	throw new Refusal(
		`${target} is not empty: it holds ${shown.join(", ")}${more}. create-afora writes only into a new or empty directory.`,
	);
}

/**
 * The files of the template in `dir`, sorted, each with the path it takes in
 * the project (`_gitignore` becomes `.gitignore`). A template holds only
 * directories and regular files: anything else throws.
 */
export async function templateFiles(dir: string): Promise<TemplateFile[]> {
	const files: TemplateFile[] = [];
	const walk = async (relative: string) => {
		const entries = await readdir(join(dir, relative), { withFileTypes: true });
		for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
			const from = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await walk(from);
			else if (entry.isFile()) {
				const renamed = RENAMED[entry.name];
				const to = renamed
					? relative
						? `${relative}/${renamed}`
						: renamed
					: from;
				files.push({ from, to });
			} else
				throw new Error(`The template file ${from} is not a regular file.`);
		}
	};
	await walk("");
	return files;
}

/**
 * Copies the template in `from` to `target`, which `checkTarget` allowed,
 * without writing into `target` itself: the files go to a new directory
 * beside it (`mkdtemp`, `.<name>-create-afora-XXXXXX`), each directory made
 * without `recursive` and each file written with the `wx` flag, which never
 * overwrites and never follows a link. The finished directory is then
 * renamed to `target`. A rename replaces only an empty directory and never
 * follows a symbolic link at `target` (it fails on a link, a file or a
 * directory that is not empty), so a target that changed after the check
 * gets nothing. A failure removes the new directory and everything in it,
 * and is thrown; `target` is left as it was. `name` replaces the `name` of
 * package.json. The files of `overlay` are added to those of `from`, or
 * replace them. Gives the paths written, relative to `target`.
 */
export async function copyTemplate(
	from: string,
	target: string,
	options: {
		readonly name: string;
		readonly exists: boolean;
		readonly overlay?: string;
	},
): Promise<string[]> {
	const merged = new Map<string, TemplateFile & { readonly dir: string }>();
	for (const dir of [from, options.overlay]) {
		if (dir === undefined) continue;
		for (const file of await templateFiles(dir))
			merged.set(file.to, { ...file, dir });
	}
	const files = [...merged.values()].sort((a, b) => (a.to < b.to ? -1 : 1));
	const staging = await mkdtemp(
		join(dirname(target), `.${basename(target)}-create-afora-`),
	);
	const written: string[] = [];
	try {
		// mkdtemp makes it 0700; a project directory gets the usual mode.
		await chmod(staging, 0o777 & ~process.umask());
		const made = new Set<string>();
		for (const file of files) {
			const parts = file.to.split("/");
			for (let i = 1; i < parts.length; i++) {
				const dir = parts.slice(0, i).join("/");
				if (made.has(dir)) continue;
				await mkdir(join(staging, dir));
				made.add(dir);
			}
			let content: string | Buffer = await readFile(join(file.dir, file.from));
			if (file.to === "package.json") {
				const manifest = JSON.parse(content.toString("utf8"));
				manifest.name = options.name;
				content = `${JSON.stringify(manifest, null, "\t")}\n`;
			}
			await writeFile(join(staging, file.to), content, { flag: "wx" });
			written.push(file.to);
		}
		await moveInto(staging, target, options.exists);
	} catch (error) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
	return written;
}

/**
 * Renames `staging` to `target`. On POSIX a rename replaces an empty
 * directory; Windows refuses one that exists, so there the empty directory
 * `checkTarget` allowed is removed first (`rmdir` removes only an empty
 * directory, or a link itself, never what a link points to).
 */
async function moveInto(
	staging: string,
	target: string,
	exists: boolean,
): Promise<void> {
	try {
		await rename(staging, target);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (
			process.platform !== "win32" ||
			!exists ||
			(code !== "EPERM" && code !== "EEXIST")
		)
			throw error;
		await rmdir(target);
		await rename(staging, target);
	}
}
