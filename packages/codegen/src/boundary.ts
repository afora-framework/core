import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import * as nodePath from "node:path";
import {
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isRooted } from "./rooted";
import { issue } from "./scope";
import type { SpecIssue } from "./spec/types";

const DEFAULT_OUTPUT_DIR = "src/domain";

type PathOf = Pick<typeof nodePath, "relative" | "isAbsolute" | "sep">;

/** Whether `path` is `root` or inside it, by the rules of `paths` (`node:path`, or its `win32`). */
export function isInsideWith(
	paths: PathOf,
	root: string,
	path: string,
): boolean {
	const rel = paths.relative(root, path);
	// On Windows a path on another drive stays absolute (`D:\\x`).
	return (
		rel === "" ||
		(!rel.startsWith(`..${paths.sep}`) &&
			rel !== ".." &&
			!paths.isAbsolute(rel))
	);
}

/** Whether `path` is `root` or inside it. */
export const isInside = (root: string, path: string): boolean =>
	isInsideWith(nodePath, root, path);
const inside = isInside;

/** The real path of the deepest part of `path` that exists, with the rest appended. */
function realWithin(path: string): string {
	let existing = path;
	const rest: string[] = [];
	while (!existsSync(existing)) {
		const parent = dirname(existing);
		if (parent === existing) return path;
		rest.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ""));
		existing = parent;
	}
	try {
		return resolve(realpathSync(existing), ...rest);
	} catch {
		return path;
	}
}

/** The directories a generated file never goes in: dependencies and version control. */
const TOOLING_DIRS = new Set(["node_modules", ".git"]);

/**
 * A path segment folded at least as far as a file system may compare it:
 * case (APFS and NTFS ignore it), compatibility forms (`ſ` is `s`, a
 * fullwidth `ｍ` is `m`), combining marks, and what Windows drops from a
 * name: a stream suffix (`:…`) and trailing dots and spaces. Folding too far
 * only refuses more.
 */
const fold = (part: string) => {
	const folded = part
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/\u0131/g, "i");
	const colon = folded.indexOf(":");
	let end = colon === -1 ? folded.length : colon;
	while (end > 0 && (folded[end - 1] === "." || folded[end - 1] === " ")) end--;
	return folded.slice(0, end);
};

/**
 * Whether a folded segment may be a Windows short (8.3) name of a tooling
 * directory: `NODE_M~1`, `GIT~1`.
 */
const shortTooling = (part: string) => {
	const match = /^([^~]{1,6})~\d+$/.exec(part);
	if (!match) return false;
	const prefix = match[1] as string;
	return [...TOOLING_DIRS].some(
		(dir) =>
			dir.startsWith(prefix) || dir.replace(/^\./, "").startsWith(prefix),
	);
};

/**
 * Whether `path` has a segment naming a tooling directory (`node_modules`,
 * `.git`), however a case-insensitive file system or Windows may spell it.
 */
export const inTooling = (path: string) =>
	path.split(/[\\/]/).some((part) => {
		const folded = fold(part);
		return TOOLING_DIRS.has(folded) || shortTooling(folded);
	});

/** The extensions a runtime tries after a relative module, in place of none. */
const MODULE_EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".json",
];

/** A `.js` module is loaded from its TypeScript source when only that exists (Bun, TypeScript). */
const SOURCE_OF: Readonly<Record<string, readonly string[]>> = {
	".js": [".ts", ".tsx"],
	".jsx": [".tsx"],
	".mjs": [".mts"],
	".cjs": [".cts"],
};

/** The files a runtime may load for the relative module at `path`, before a `package.json` says more. */
function moduleFiles(path: string): string[] {
	const extension = extname(path);
	return [
		path,
		...MODULE_EXTENSIONS.map((ext) => path + ext),
		...(SOURCE_OF[extension] ?? []).map(
			(ext) => path.slice(0, -extension.length) + ext,
		),
		...MODULE_EXTENSIONS.map((ext) => join(path, `index${ext}`)),
		join(path, "package.json"),
	];
}

/** The entry points a directory's `package.json` names (`main`, `module`, every string of `exports`). */
function manifestEntries(manifest: string): string[] {
	let pkg: unknown;
	try {
		pkg = JSON.parse(readFileSync(manifest, "utf8"));
	} catch {
		return [];
	}
	if (typeof pkg !== "object" || pkg === null) return [];
	const entries: string[] = [];
	const collect = (value: unknown, depth: number): void => {
		if (typeof value === "string") entries.push(value);
		else if (typeof value === "object" && value !== null && depth < 8) {
			for (const item of Object.values(value)) collect(item, depth + 1);
		}
	};
	const { main, module, exports } = pkg as Record<string, unknown>;
	collect(main, 0);
	collect(module, 0);
	collect(exports, 0);
	return entries;
}

/** The spec file an `extends` path reads: a directory means its `afora.json`. */
export function specFileOf(path: string): string {
	return path.endsWith(".json") ? path : resolve(path, "afora.json");
}

/**
 * Where a runtime loads the relative module `module` from `from`: Node and
 * Bun resolve it as a URL, which reads `?` as a query, `#` as a fragment,
 * `\\` as `/` and `%2e%2e` as `..`, none of which `path.resolve` does.
 */
function urlTarget(from: string, module: string): string | undefined {
	try {
		const url = new URL(module, pathToFileURL(`${from}${sep}`));
		url.search = "";
		url.hash = "";
		return fileURLToPath(url);
	} catch {
		return undefined;
	}
}

/**
 * Why a module cannot be trusted to mean what `path.resolve` says it means.
 * A runtime resolves a relative module as a URL, where a backslash is a `/`
 * and `%2e%2e` is `..`, so `./a\\..\\..\\x` leaves the directory whatever
 * `resolve` says on POSIX; control characters have no place in a module.
 */
export function specifierProblem(module: string): string | undefined {
	if (module.includes("\\")) return "has a backslash";
	if (module.includes("%")) return "has a percent-encoded character";
	if (/[?#]/.test(module))
		return 'has a "?" or "#", which a URL reads as a query or a fragment';
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	if (/[\u0000-\u001f\u007f]/.test(module)) return "has a control character";
	return undefined;
}

/**
 * Why a package specifier cannot be trusted to stay a package: a `.` or `..`
 * segment (`pkg/../../x` resolves from `node_modules/pkg` to anywhere), an
 * empty segment, or a module built into the runtime (`fs`, `child_process`,
 * `bun`), which is not a package of the project.
 */
export function packageProblem(module: string): string | undefined {
	if (
		module
			.split("/")
			.some((part) => part === "" || part === "." || part === "..")
	) {
		return 'has an empty, "." or ".." segment, so it can resolve outside the package';
	}
	if (isBuiltin(module) || module === "bun" || module.startsWith("bun/")) {
		return "is a module built into the runtime";
	}
	return undefined;
}

/** A module that is a file path, not a package: relative, absolute or a URL. */
function isPathModule(module: string): boolean {
	return (
		module.startsWith(".") ||
		module.startsWith("/") ||
		module.startsWith("\\") ||
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(module)
	);
}

/**
 * The places where `spec` reaches outside the project directory `root`: an
 * `{ "import": "<module>#<name>" }` whose module is a file outside it (the
 * functions of `run` steps, hand-written use cases, hooks, stages, providers,
 * handlers), and an `extends` that names a spec file outside it. A relative
 * module resolves from the output directory, as the generated code imports
 * it; a package name is left to the dependencies of the project. Absolute
 * paths and URLs are refused whatever they point to.
 *
 * `validateSpec` does not run this: a spec has no directory of its own. A
 * tool that takes a spec from someone it does not trust (an agent) runs it
 * with the directory it is allowed to write in.
 */
export function projectBoundaryIssues(
	spec: unknown,
	root: string,
): SpecIssue[] {
	return issuesOf(spec, root, root, false);
}

/**
 * `projectBoundaryIssues` for a spec whose file is in `specDir` (a spec it
 * extends): its `extends` and output directory resolve from there, and
 * nothing may leave `root`. Its output directory is held to every rule of
 * one (relative, no `..`, inside `root`), since `validateSpec` only checks
 * the spec it is given.
 */
export function boundaryIssues(
	spec: unknown,
	root: string,
	specDir: string,
): SpecIssue[] {
	return issuesOf(spec, root, specDir, true);
}

function issuesOf(
	spec: unknown,
	root: string,
	specDir: string,
	confineOutput: boolean,
): SpecIssue[] {
	const issues: SpecIssue[] = [];
	if (typeof spec !== "object" || spec === null) return issues;
	const base = resolve(root);
	const realBase = realWithin(base);
	const home = resolve(base, specDir);
	const given = (spec as { output?: { dir?: unknown } }).output?.dir;
	const outputDir = resolve(
		home,
		typeof given === "string" ? given : DEFAULT_OUTPUT_DIR,
	);

	/** Whether a file that exists at `path` is, or is under, a link that leaves the project. */
	const linkLeaves = (path: string): boolean => {
		try {
			lstatSync(path);
		} catch {
			return false;
		}
		try {
			return !inside(realBase, realpathSync(path));
		} catch {
			// A dangling link: where it would lead is not known, so it is not followed.
			return true;
		}
	};

	/**
	 * Whether the module at `path` reaches outside the project through a link:
	 * the path as written (or its deepest existing directory), or any file a
	 * runtime may load for it.
	 */
	const leavesByLink = (
		path: string,
		files: (path: string) => readonly string[],
	): boolean => {
		if (!inside(realBase, realWithin(path))) return true;
		for (const file of files(path)) {
			if (linkLeaves(file)) return true;
			if (file.endsWith(`${sep}package.json`) && existsSync(file)) {
				const dir = dirname(file);
				for (const entry of manifestEntries(file)) {
					const target = resolve(dir, entry);
					if (!inside(base, target)) return true;
					if (moduleFiles(target).some(linkLeaves)) return true;
				}
			}
		}
		return false;
	};

	const check = (
		module: string,
		from: string,
		path: readonly (string | number)[],
		what: string,
		files: (path: string) => readonly string[] = moduleFiles,
	) => {
		const problem =
			specifierProblem(module) ??
			(isPathModule(module) ? undefined : packageProblem(module));
		if (problem) {
			issues.push(
				issue(
					path,
					"outside_project",
					`${what} "${module}" ${problem}; use a path relative to the project, inside it, or a package of the project.`,
				),
			);
			return;
		}
		if (!isPathModule(module)) return;
		if (!module.startsWith(".")) {
			issues.push(
				issue(
					path,
					"outside_project",
					// An extends entry is named by its index: it can be an absolute
					// path of the machine, which a message never quotes.
					`${path[0] === "extends" ? `extends entry ${path[1]}` : `${what} "${module}"`} is an absolute path or a URL; use a path relative to the project, inside it, or a package.`,
				),
			);
			return;
		}
		const target = resolve(from, module);
		const loaded = urlTarget(from, module);
		if (!inside(base, target) || !loaded || !inside(base, loaded)) {
			issues.push(
				issue(
					path,
					"outside_project",
					`${what} "${module}" is outside the project directory.`,
				),
			);
		} else if (
			leavesByLink(target, files) ||
			(loaded !== target && leavesByLink(loaded, files))
		) {
			issues.push(
				issue(
					path,
					"outside_project",
					`${what} "${module}" goes through a symbolic link that leaves the project directory.`,
				),
			);
		}
	};

	// For the spec checked first, an output.dir that climbs out (`..`,
	// absolute) is `invalid_output` of validateSpec; a spec it extends is not
	// validated on its own, so here it is refused like any other way out.
	if (typeof given === "string") {
		const climbs =
			isAbsolute(given) ||
			isRooted(given) ||
			/(^|[\\/])\.\.([\\/]|$)/.test(given) ||
			!inside(base, outputDir);
		if (climbs) {
			if (confineOutput) {
				issues.push(
					issue(
						["output", "dir"],
						"outside_project",
						`The output directory "${given}" is not a relative directory inside the project directory (no "..").`,
					),
				);
			}
		} else {
			const real = realWithin(outputDir);
			const escapes = !inside(realBase, real);
			// The directory as written, and where it really is: a link to node_modules counts.
			const tooling =
				inTooling(given) ||
				inTooling(relative(base, outputDir)) ||
				(!escapes && inTooling(relative(realBase, real)));
			if (tooling || escapes) {
				issues.push(
					issue(
						["output", "dir"],
						"outside_project",
						tooling
							? `The output directory "${given}" is inside node_modules or .git; generate into a directory of your sources.`
							: `The output directory "${given}" goes through a symbolic link that leaves the project directory.`,
					),
				);
			}
		}
	}

	const references = (spec as { extends?: unknown }).extends;
	if (Array.isArray(references)) {
		for (const [index, reference] of references.entries()) {
			if (typeof reference === "string") {
				check(
					reference,
					home,
					["extends", index],
					"The extended spec",
					// What is read: the path, or the afora.json of a directory.
					(path) => [path, specFileOf(path)],
				);
			}
		}
	}

	const seen = new Set<object>();
	const walk = (value: unknown, path: readonly (string | number)[]): void => {
		if (typeof value !== "object" || value === null || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const [index, item] of value.entries()) walk(item, [...path, index]);
			return;
		}
		const record = value as Record<string, unknown>;
		if (typeof record.import === "string") {
			const at = record.import.lastIndexOf("#");
			check(
				at > 0 ? record.import.slice(0, at) : record.import,
				outputDir,
				[...path, "import"],
				"The imported module",
			);
		}
		for (const [key, item] of Object.entries(record))
			walk(item, [...path, key]);
	};
	walk(spec, []);
	return issues;
}
