/**
 * What `afora new package` writes: a package for afora of one kind, from
 * the templates of `@afora/cli` (`templates/<kind>` and `templates/_shared`),
 * with its package.json made here. Pure work on names and files: the
 * command around it (`new-package.ts`) parses, asks and prints.
 */
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The kinds of package `afora new package` writes. */
export const PACKAGE_KINDS = [
	"provider",
	"sink",
	"service",
	"property",
	"formula",
] as const;

/** A kind of package. */
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** Where the templates are: `templates/` beside `src/` and `dist/`. */
export const PACKAGE_TEMPLATES_DIR = fileURLToPath(
	new URL("../templates", import.meta.url),
);

/** Why a package cannot be written: nothing was. */
export class ScaffoldRefusal extends Error {
	override readonly name = "ScaffoldRefusal";
}

/** The keyword of each kind, beside `afora` (VERSIONING.md, "Packages built on afora"). */
const KEYWORDS: Readonly<Record<PackageKind, readonly string[]>> = {
	provider: ["afora-provider", "repository", "provider"],
	sink: ["afora-sink", "http", "server"],
	service: ["afora-service", "service"],
	property: ["afora-plugin", "property", "blueprint"],
	formula: ["afora-formula", "formula", "entity"],
};

/** The catalog key of each kind that codegen names; a property has none. */
const CATALOG: Readonly<Record<PackageKind, string | undefined>> = {
	provider: "providers",
	sink: "stages",
	service: "services",
	property: undefined,
	formula: "formulas",
};

/** The export the catalog names, from the camel-case name. */
const EXPORT: Readonly<Record<PackageKind, (camel: string) => string>> = {
	formula: (camel) =>
		`${(camel[0] as string).toUpperCase()}${camel.slice(1)}Formulas`,
	provider: (camel) => `${camel}Provider`,
	sink: (camel) => `${camel}Sink`,
	service: (camel) => `${camel}Service`,
	property: (camel) => camel,
};

/** What each kind is, in the description of its package.json. */
const DESCRIPTION: Readonly<Record<PackageKind, string>> = {
	provider: "A repository provider for afora.",
	sink: "A sink for afora that serves the operations of an output over HTTP.",
	service: "A service for afora: a client of a system outside the application.",
	property: "A property for afora, and a blueprint plugin that adds it to ctx.",
	formula:
		"A formula for afora: the keys, use cases and routes an entity gets by naming it.",
};

/** The catalog names afora has built in, which a package must not take; a formula has the name of its record plugin too. */
const BUILT_IN: Readonly<Record<string, readonly string[]>> = {
	providers: ["inMemory"],
	stages: ["select", "openapi", "messages"],
	services: [],
	formulas: [
		"publishable",
		"archivable",
		"taggable",
		"ownable",
		"authenticatable",
		"softDeletable",
		"searchable",
		"verifiable",
		"session",
		"sessionDevice",
		"emailLink",
		"accountLink",
		"secondFactor",
		"identity",
		"apiKey",
		"teamMember",
		"teamInvitation",
	],
};

/** The keys of a blueprint context that are not fields (`RESERVED_KEYS` of the core): no plugin may add them. */
const RESERVED_CTX_KEYS: readonly string[] = [
	"optional",
	"list",
	"listOf",
	"optionalOf",
	"propertyOf",
	"variantOf",
];

/** The versions of the tools a package develops with. */
const DEV_TOOLS = {
	typebox: "^1.4.7",
	typescript: "^5.9.3",
	"@types/bun": "^1.4.4",
} as const;

/** Names npm refuses for a new package. */
const RESERVED_NAMES = new Set(["node_modules", "favicon.ico"]);

/** The modules built into Node, which npm refuses as the name of a new package. */
const NODE_BUILTINS = new Set(
	"assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib".split(
		" ",
	),
);

/** A part of a package name: lowercase, digits, `-`, `.`, `_` and `~`, not starting with `.` or `_`. */
const PART = /^[a-z0-9~-][a-z0-9._~-]*$/;

/**
 * Why `name` cannot be the name of a new npm package, or `undefined` when
 * it can: `name` or `@scope/name`, at most 214 characters, lowercase, and
 * not a module built into Node.
 */
export function packageNameProblem(name: string): string | undefined {
	if (name.length === 0) return "it is empty";
	if (name.length > 214) return "it is longer than 214 characters";
	if (name !== name.trim()) return "it has spaces around it";
	const parts = name.startsWith("@") ? name.slice(1).split("/") : [name];
	if (name.startsWith("@") && parts.length !== 2)
		return "a scoped name is @scope/name";
	if (!name.startsWith("@") && name.includes("/"))
		return "a name with / is @scope/name";
	for (const part of parts) {
		if (!PART.test(part))
			return "it may hold only lowercase letters, digits, -, ., _ and ~, and not start with . or _";
	}
	const last = parts.at(-1) as string;
	// npm takes ~ in a scope, but no longer in the name of a new package.
	if (last.includes("~")) return "a new package name may not hold ~";
	if (
		!name.startsWith("@") &&
		(RESERVED_NAMES.has(last) || NODE_BUILTINS.has(last))
	)
		return `"${last}" is a name npm refuses`;
	return undefined;
}

/** The names a package of `kind` called `name` gets in its code. */
export interface PackageNames {
	/** The npm name. */
	readonly name: string;
	/** The name in the catalog, in lower camel case: `audit`. */
	readonly camel: string;
	/** The same in upper camel case, for types and classes: `Audit`. */
	readonly pascal: string;
	/** The export the catalog names: `auditProvider`. */
	readonly export: string;
}

/**
 * The names of a package: the npm name without its scope, `afora-` and the
 * kind (`afora-provider-audit-log` and `@acme/afora-audit-log` give
 * `auditLog`). Throws `ScaffoldRefusal` when nothing is left, when it does
 * not start with a letter, or when it is a catalog name afora has built in.
 */
export function namesOf(name: string, kind: PackageKind): PackageNames {
	let base = name.startsWith("@") ? (name.split("/")[1] as string) : name;
	if (base.startsWith("afora-")) base = base.slice("afora-".length);
	for (const prefix of [`${kind}-`, kind === "property" ? "plugin-" : ""]) {
		if (prefix && base.startsWith(prefix)) base = base.slice(prefix.length);
	}
	const words = base.split(/[-._~]+/).filter((word) => word !== "");
	const camel = words
		.map((word, i) => (i === 0 ? word : word[0]?.toUpperCase() + word.slice(1)))
		.join("");
	if (!/^[a-z][A-Za-z0-9]*$/.test(camel)) {
		throw new ScaffoldRefusal(
			`"${name}" leaves no name for the code: after the scope, "afora-" and "${kind}-" it must start with a letter (afora-${kind}-<name>, or @scope/afora-<name>).`,
		);
	}
	if (kind === "property" && RESERVED_CTX_KEYS.includes(camel)) {
		throw new ScaffoldRefusal(
			`"${camel}" is a key every blueprint context has: give the property another name.`,
		);
	}
	const key = CATALOG[kind];
	if (key && BUILT_IN[key]?.includes(camel)) {
		throw new ScaffoldRefusal(
			`"${camel}" is a ${key.slice(0, -1)} afora has built in: give the package another name.`,
		);
	}
	return {
		name,
		camel,
		pascal: (camel[0] as string).toUpperCase() + camel.slice(1),
		export: EXPORT[kind](camel),
	};
}

/**
 * The peer range of `@afora/core` for a package written against `version`
 * (VERSIONING.md, "Packages built on afora"): `^27.1.0` for a release, and
 * `>=27.1.0-beta.3 <28` for a prerelease, which admits the prereleases of
 * that version from this one on and every release of the major, but not a
 * prerelease of a later minor nor the next major. A package that imports
 * `@afora/core/experimental`, as a formula does, is held to one `minor`:
 * `~27.2.0`, or `>=27.2.0-beta.6 <27.3`.
 */
export function corePeerRangeOf(version: string, minorOnly = false): string {
	const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(version);
	if (!match) return "^27.1.0";
	const [, major, minor, patch, pre] = match;
	const next = minorOnly
		? `${major}.${Number(minor) + 1}`
		: `${Number(major) + 1}`;
	return pre
		? `>=${major}.${minor}.${patch}${pre} <${next}`
		: `${minorOnly ? "~" : "^"}${major}.${minor}.${patch}`;
}

/** The package.json of a new package. */
function manifestOf(
	kind: PackageKind,
	names: PackageNames,
	version: string,
	options: {
		readonly license?: boolean;
		/** The `"afora"` field, when the template of the kind gives it whole. */
		readonly afora?: unknown;
	} = {},
): Record<string, unknown> {
	const key = CATALOG[kind];
	return {
		name: names.name,
		version: "0.1.0",
		description: DESCRIPTION[kind],
		keywords: ["afora", ...KEYWORDS[kind]],
		...(options.license ? { license: "MIT" } : {}),
		type: "module",
		main: "./dist/index.js",
		types: "./dist/index.d.ts",
		exports: {
			".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
			"./package.json": "./package.json",
		},
		files: options.license ? ["dist", "LICENSE"] : ["dist"],
		scripts: {
			build: "tsc",
			typecheck: "tsc --noEmit",
			test: "bun test",
			...(kind === "formula" ? { catalog: "bun scripts/catalog.ts" } : {}),
			prepublishOnly: "tsc",
		},
		peerDependencies: {
			"@afora/core": corePeerRangeOf(version, kind === "formula"),
			typebox: "^1",
		},
		devDependencies: {
			"@afora/core": version,
			...DEV_TOOLS,
		},
		...(options.afora !== undefined
			? { afora: options.afora }
			: key
				? {
						afora: {
							[key]: [
								{
									name: names.camel,
									export: names.export,
									...(kind === "sink" ? { kind: "sink" } : {}),
								},
							],
						},
					}
				: {}),
	};
}

/** The MIT license, for `--license`. */
const mitLicense = (name: string, year: number) => `MIT License

Copyright (c) ${year} the authors of ${name}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

/** The words of the templates that become the names of the package. */
const TOKENS = {
	name: "afora-template-package",
	pascal: "AforaTemplate",
	camel: "aforaTemplate",
} as const;

/** The text of a template file with the names of the package in it. */
function render(text: string, names: PackageNames): string {
	return text
		.split(TOKENS.name)
		.join(names.name)
		.split(TOKENS.pascal)
		.join(names.pascal)
		.split(TOKENS.camel)
		.join(names.camel);
}

/** The identifiers of a template's code, without its comments and strings. */
function identifiersOf(code: string): string[] {
	const bare = code
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/\/\/[^\n]*/g, " ")
		.replace(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
	return bare.match(/[A-Za-z_$][\w$]*/g) ?? [];
}

/**
 * Throws `ScaffoldRefusal` when a name the templates of a kind declare from
 * the package name (`AforaTemplate`, `aforaTemplatePlugin`...) would be one
 * the same code already uses (an import such as `Type`, a global such as
 * `Map`), which would give code that does not compile. The bare camel-case
 * name is left out: the templates use it only as a key or in a string.
 */
function assertNoCollision(
	sources: readonly string[],
	names: PackageNames,
): void {
	const own = (word: string) =>
		word.includes(TOKENS.pascal) || word.includes(TOKENS.camel);
	const used = new Set<string>();
	const declared = new Set<string>();
	for (const source of sources) {
		for (const word of identifiersOf(source)) {
			if (!own(word)) used.add(word);
			else if (word !== TOKENS.camel) declared.add(render(word, names));
		}
	}
	const clash = [...declared].find((word) => used.has(word));
	if (clash !== undefined) {
		throw new ScaffoldRefusal(
			`"${names.name}" would declare ${clash}, a name the code of the template already uses: give the package another name.`,
		);
	}
}

/** The file of a template that is the `"afora"` field of its package.json, where a name is not all there is to say. */
const AFORA_FIELD = "_catalog.json";

/** Template files whose name changes in the package (npm drops a .gitignore from a tarball). */
const RENAMED: Readonly<Record<string, string>> = { _gitignore: ".gitignore" };

/** The files of a template directory, relative to it, with `/`, sorted. */
async function filesOf(dir: string, prefix = ""): Promise<string[]> {
	const out: string[] = [];
	const entries = await readdir(join(dir, prefix), { withFileTypes: true });
	for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
		const path = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) out.push(...(await filesOf(dir, path)));
		else if (entry.isFile()) out.push(path);
	}
	return out;
}

/** The files of a package of `kind`: their path in the package and their text. */
export async function packageFiles(
	kind: PackageKind,
	names: PackageNames,
	options: {
		readonly version: string;
		readonly license?: boolean;
		readonly templatesDir?: string;
		readonly year?: number;
	},
): Promise<{ readonly path: string; readonly text: string }[]> {
	const root = options.templatesDir ?? PACKAGE_TEMPLATES_DIR;
	const files: { path: string; text: string }[] = [];
	let afora: unknown;
	const code: string[] = [];
	for (const dir of ["_shared", kind]) {
		for (const path of await filesOf(join(root, dir))) {
			const name = basename(path);
			const target = RENAMED[name]
				? join(dirname(path), RENAMED[name]).split(sep).join("/")
				: path;
			const text = await readFile(join(root, dir, path), "utf8");
			if (path === AFORA_FIELD) {
				afora = JSON.parse(render(text, names));
				continue;
			}
			if (path.endsWith(".ts")) code.push(text);
			files.push({
				path: target.startsWith("./") ? target.slice(2) : target,
				text: render(text, names),
			});
		}
	}
	assertNoCollision(code, names);
	const manifest = manifestOf(kind, names, options.version, {
		...options,
		afora,
	});
	files.push({
		path: "package.json",
		text: `${JSON.stringify(manifest, null, "\t")}\n`,
	});
	if (options.license) {
		files.push({
			path: "LICENSE",
			text: mitLicense(names.name, options.year ?? new Date().getFullYear()),
		});
	}
	return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const inside = (root: string, path: string) => {
	const rel = relative(root, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** The real path of the deepest part of `path` that exists, with the rest appended. */
async function realWithin(path: string): Promise<string> {
	const rest: string[] = [];
	let at = path;
	for (;;) {
		try {
			return join(await realpath(at), ...rest);
		} catch {
			const parent = dirname(at);
			if (parent === at) return path;
			rest.unshift(basename(at));
			at = parent;
		}
	}
}

/**
 * Checks that `target` is a place to write a new package from `cwd`: inside
 * `cwd` (also through symbolic links), not a symbolic link itself, and a
 * directory that does not exist or is empty. Gives whether it exists;
 * throws `ScaffoldRefusal` otherwise.
 */
export async function checkPackageTarget(
	cwd: string,
	target: string,
	shown: string,
): Promise<boolean> {
	if (
		!inside(cwd, target) ||
		!inside(await realpath(cwd), await realWithin(target))
	) {
		throw new ScaffoldRefusal(
			`${shown} is outside the current directory: afora new package writes only under it.`,
		);
	}
	if (relative(cwd, target) === "")
		throw new ScaffoldRefusal(
			"--dir is the current directory: give a new directory under it.",
		);
	let stat: Awaited<ReturnType<typeof lstat>>;
	try {
		stat = await lstat(target);
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return false;
		throw error;
	}
	if (stat.isSymbolicLink())
		throw new ScaffoldRefusal(
			`${shown} is a symbolic link: nothing was written.`,
		);
	if (!stat.isDirectory())
		throw new ScaffoldRefusal(
			`${shown} exists and is not a directory: nothing was written.`,
		);
	const entries = await readdir(target);
	if (entries.length > 0) {
		const listed = entries.sort().slice(0, 5).join(", ");
		throw new ScaffoldRefusal(
			`${shown} is not empty (${listed}${entries.length > 5 ? ", ..." : ""}): afora new package writes only into a new or empty directory, and overwrites nothing.`,
		);
	}
	return true;
}

/**
 * Writes `files` into `target`, which `checkPackageTarget` allowed: into a
 * new directory beside it first, each file with the `wx` flag (never
 * overwriting, never following a link), then renamed to `target`, so a
 * failure leaves nothing behind and a target that changed meanwhile gets
 * nothing. The parents of `target` are made when missing, and removed
 * again when the write fails.
 */
export async function writePackage(
	target: string,
	files: readonly { readonly path: string; readonly text: string }[],
	exists: boolean,
): Promise<void> {
	// The first directory made for the parents, removed again on a failure.
	const made = await mkdir(dirname(target), { recursive: true });
	// Only empty directories, from the parent of `target` up to `made`.
	const removeMade = async () => {
		if (made === undefined) return;
		for (let dir = dirname(target); inside(made, dir); dir = dirname(dir)) {
			try {
				await rmdir(dir);
			} catch {
				return;
			}
			if (dir === made) return;
		}
	};
	let staging: string;
	try {
		staging = await mkdtemp(
			join(dirname(target), `.${basename(target)}-afora-new-`),
		);
	} catch (error) {
		await removeMade();
		throw error;
	}
	try {
		await chmod(staging, 0o777 & ~process.umask());
		for (const file of files) {
			await mkdir(join(staging, dirname(file.path)), { recursive: true });
			await writeFile(join(staging, file.path), file.text, { flag: "wx" });
		}
		try {
			await rename(staging, target);
		} catch (error) {
			const code = (error as { code?: string }).code;
			// Windows does not rename over an empty directory.
			if (!exists || (code !== "EPERM" && code !== "EEXIST")) throw error;
			await rmdir(target);
			await rename(staging, target);
		}
	} catch (error) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		await removeMade();
		throw error;
	}
}
