import {
	lstat,
	mkdir,
	readdir,
	readFile,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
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
 * Copies the template in `from` into `target`, which `checkTarget` allowed:
 * the directory is made when it does not exist, each directory of the
 * template is made with `mkdir` (never `recursive`, so one that appeared in
 * the meantime, a symbolic link included, fails) and each file is written
 * with the `wx` flag, which never overwrites and never follows a link at
 * its path. `name` replaces the `name` of package.json. A failure removes
 * the directory create-afora made, when it is still empty, and is thrown.
 * Gives the paths written, relative to `target`.
 */
export async function copyTemplate(
	from: string,
	target: string,
	options: { readonly name: string; readonly exists: boolean },
): Promise<string[]> {
	const files = await templateFiles(from);
	if (!options.exists) await mkdir(target);
	const made = new Set<string>();
	const written: string[] = [];
	try {
		for (const file of files) {
			const parts = file.to.split("/");
			for (let i = 1; i < parts.length; i++) {
				const dir = parts.slice(0, i).join("/");
				if (made.has(dir)) continue;
				await mkdir(join(target, dir));
				made.add(dir);
			}
			let content: string | Buffer = await readFile(join(from, file.from));
			if (file.to === "package.json") {
				const manifest = JSON.parse(content.toString("utf8"));
				manifest.name = options.name;
				content = `${JSON.stringify(manifest, null, "\t")}\n`;
			}
			await writeFile(join(target, file.to), content, { flag: "wx" });
			written.push(file.to);
		}
	} catch (error) {
		if (written.length === 0 && made.size === 0 && !options.exists)
			await rmdir(target).catch(() => {});
		throw error;
	}
	return written;
}
