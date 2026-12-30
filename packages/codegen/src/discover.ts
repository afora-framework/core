import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { FormulaCatalogEntry } from "@afora/core/experimental";
import { isInside, packageProblem, specifierProblem } from "./boundary";
import type { CatalogKey } from "./catalog-module";
import { keepUnread } from "./formula-installed";
import { packageParts } from "./load";
import { issue } from "./scope";
import type {
	CodegenOptions,
	EventPolicyCatalogEntry,
	ProviderCatalogEntry,
	QueueCatalogEntry,
	ServiceCatalogEntry,
	SpecIssue,
	StageCatalogEntry,
} from "./spec/types";

/** Where a catalog entry found by `discoverCatalog` comes from: the name of the package whose `"afora"` field gives it. */
export interface DiscoveredEntry {
	readonly package: string;
}

/**
 * The catalogs `discoverCatalog` gathers from the `"afora"` fields of the
 * packages a project depends on, each entry with its `package`, and the
 * problems found on the way (a field that is not an object, an entry that
 * is not one, a `module` that leaves its package, a name two packages give).
 * It is a `CodegenOptions`: pass it to `validateSpec` and `generate`.
 */
export interface DiscoveredCatalog extends CodegenOptions {
	readonly providers: readonly (ProviderCatalogEntry & DiscoveredEntry)[];
	readonly stages: readonly (StageCatalogEntry & DiscoveredEntry)[];
	readonly policies: readonly (EventPolicyCatalogEntry & DiscoveredEntry)[];
	readonly services: readonly (ServiceCatalogEntry & DiscoveredEntry)[];
	/** The formulas of packages. @experimental */
	readonly formulas: readonly (FormulaCatalogEntry & DiscoveredEntry)[];
	readonly queues: readonly (QueueCatalogEntry & DiscoveredEntry)[];
	readonly issues: readonly SpecIssue[];
	/** The dependencies that are not installed, or are linked from outside the project, so not read. */
	readonly unread?: readonly string[];
}

/** The kinds of entry an `"afora"` field holds, in the order they are read. */
const CATALOG_KEYS: readonly CatalogKey[] = [
	"providers",
	"stages",
	"policies",
	"services",
	"formulas",
	"queues",
];

/** The issue code of a problem of each catalog, as `validateSpec` gives it for a flag. */
const CODES: Readonly<Record<CatalogKey, string>> = {
	providers: "invalid_provider_catalog",
	stages: "invalid_stage_catalog",
	policies: "invalid_policy_catalog",
	services: "invalid_service_catalog",
	formulas: "invalid_formula_catalog",
	queues: "invalid_queue_catalog",
};

/** What chooses between two packages that give one name; `queues` have no flag. */
const CATALOG_FLAGS: Readonly<Record<CatalogKey, string>> = {
	providers: "--providers",
	stages: "--stages",
	policies: "--policies",
	services: "--services",
	formulas: "--formulas",
	queues: '{ "import": "<package>#<export>" }',
};

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads `file` as JSON; `undefined` when it is not there. */
export async function readJson(
	file: string,
): Promise<
	{ readonly value: unknown } | { readonly invalid: true } | undefined
> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch {
		return undefined;
	}
	try {
		return { value: JSON.parse(text) };
	} catch {
		return { invalid: true };
	}
}

/** The names of the packages `manifest` lists in `dependencies` and `devDependencies`, sorted. */
export function directDependencies(manifest: Json): string[] {
	const names = new Set<string>();
	for (const key of ["dependencies", "devDependencies"]) {
		const deps = manifest[key];
		if (!isRecord(deps)) continue;
		for (const name of Object.keys(deps)) {
			const parts = packageParts(name);
			// A name with a subpath is not a package name.
			if (parts !== undefined && parts.subpath === "") names.add(name);
		}
	}
	return [...names].sort();
}

/**
 * The `module` of an entry of the package `pkg`: the package itself when
 * left out, a relative path as a subpath of the package (`./x.js` is
 * `pkg/x.js`), and another package as it is. Why not, as `problem`: a path
 * that leaves the package (a `..` segment, an absolute path), a URL or a
 * scheme (`file:`, `data:`, `node:`), a `%`, `?`, `#`, backslash or control
 * character (which a resolver may decode or cut), an empty, `.` or `..`
 * segment in a package name, or a module built into the runtime.
 */
function moduleOf(
	pkg: string,
	module: unknown,
): { readonly module: string } | { readonly problem: string } {
	if (module === undefined) return { module: pkg };
	if (typeof module !== "string" || module === "") {
		return { problem: "must be a package or a path inside the package" };
	}
	const specifier = specifierProblem(module);
	if (specifier !== undefined) return { problem: specifier };
	if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(module)) {
		return { problem: "is a URL, or names a scheme" };
	}
	if (module.startsWith("/")) return { problem: "is an absolute path" };
	if (module.startsWith(".")) {
		if (module === "." || module === "./") return { module: pkg };
		if (!module.startsWith("./")) return { problem: "leaves the package" };
		const parts = module.slice(2).split("/");
		if (parts.some((part) => part === ".."))
			return { problem: "leaves the package" };
		if (
			parts.some(
				(part) =>
					part === "" || part === "." || part.toLowerCase() === "node_modules",
			)
		) {
			return {
				problem: 'has an empty or "." segment, or goes through node_modules',
			};
		}
		return { module: `${pkg}/${parts.join("/")}` };
	}
	const problem = packageProblem(module);
	return problem === undefined ? { module } : { problem };
}

/** What one package (or the project) gives, by kind. */
interface Found {
	readonly package: string;
	readonly entries: Record<CatalogKey, Json[]>;
}

/**
 * Reads the `"afora"` field of one manifest. `own` is the project's own
 * package.json, whose relative modules are kept as written (relative to the
 * output directory, as in a module given by flag).
 */
function fieldOf(
	pkg: string,
	field: unknown,
	own: boolean,
	issues: SpecIssue[],
): Found | undefined {
	if (field === undefined) return undefined;
	if (!isRecord(field)) {
		issues.push(
			issue(
				[],
				"invalid_afora_field",
				`${pkg}: the "afora" field of its package.json must be an object: { "providers"?: [...], "stages"?: [...], "policies"?: [...], "services"?: [...], "formulas"?: [...], "queues"?: [...] }.`,
			),
		);
		return undefined;
	}
	const found: Found = {
		package: pkg,
		entries: {
			providers: [],
			stages: [],
			policies: [],
			services: [],
			formulas: [],
			queues: [],
		},
	};
	for (const key of CATALOG_KEYS) {
		const list = field[key];
		if (list === undefined) continue;
		const bad = (message: string) =>
			issues.push(issue([], CODES[key], `${pkg}: ${message}`));
		if (!Array.isArray(list)) {
			bad(`"afora.${key}" must be an array of { name, module?, export }.`);
			continue;
		}
		for (const [index, entry] of list.entries()) {
			if (!isRecord(entry)) {
				bad(`${key}[${index}]: an entry is { name, module?, export }.`);
				continue;
			}
			if (typeof entry.name !== "string" || entry.name === "") {
				bad(`${key}[${index}]: "name" must be a non-empty string.`);
				continue;
			}
			const resolved = own
				? entry.module === undefined
					? { module: pkg }
					: typeof entry.module === "string" && entry.module !== ""
						? { module: entry.module }
						: { problem: "must be a package or a path" }
				: moduleOf(pkg, entry.module);
			if ("problem" in resolved) {
				bad(
					`${key}[${index}]: "module" ${JSON.stringify(entry.module)} ${resolved.problem}; it must be a path inside the package, or another package.`,
				);
				continue;
			}
			const { module } = resolved;
			// What a formula tells is checked as that of its package.
			if (
				!own &&
				key === "formulas" &&
				module !== pkg &&
				!module.startsWith(`${pkg}/`)
			) {
				bad(
					`${key}[${index}]: "module" ${JSON.stringify(entry.module)} is another package; a formula is given by the package that has its code.`,
				);
				continue;
			}
			let tables = entry.tables;
			if (!own && key === "providers" && isRecord(tables)) {
				if (tables.module !== undefined) {
					const tablesModule = moduleOf(pkg, tables.module);
					if ("problem" in tablesModule) {
						bad(
							`${key}[${index}]: "tables.module" ${JSON.stringify(tables.module)} ${tablesModule.problem}; it must be a path inside the package, or another package.`,
						);
						continue;
					}
					tables = { ...tables, module: tablesModule.module };
				}
			}
			found.entries[key].push({
				...entry,
				module,
				...(tables === undefined ? {} : { tables }),
				package: pkg,
			});
		}
	}
	return found;
}

/**
 * The catalogs the packages of a project declare, by convention: the
 * `"afora"` field of the `package.json` of each package the project lists
 * in `dependencies` or `devDependencies` (never a dependency of a
 * dependency), found only in `<root>/node_modules` and only when it really
 * is inside `root` (a package linked from outside it is not read), and the
 * field of the project's own `package.json`. Nothing is imported: the field
 * is read as JSON. An entry's `module` defaults to its package; a relative
 * one is a path inside the package (`./x.js` gives `<package>/x.js`), and
 * one that leaves it is refused. Two packages giving one name for one kind
 * is an issue naming both, and neither is kept. Problems are `issues`, never
 * thrown; a project without a `package.json` gives empty catalogs.
 */
export async function discoverCatalog(
	root: string,
): Promise<DiscoveredCatalog> {
	const issues: SpecIssue[] = [];
	const empty = (): DiscoveredCatalog => ({
		providers: [],
		stages: [],
		policies: [],
		services: [],
		formulas: [],
		queues: [],
		issues,
	});
	const realRoot = await realpath(root).catch(() => undefined);
	if (realRoot === undefined) return empty();
	const read = await readJson(join(realRoot, "package.json"));
	if (read === undefined) return empty();
	if ("invalid" in read || !isRecord(read.value)) {
		issues.push(
			issue(
				[],
				"invalid_afora_field",
				"The package.json of the project is not a JSON object: no catalog was read from it.",
			),
		);
		return empty();
	}
	const manifest = read.value;
	const found: Found[] = [];
	const own = fieldOf(
		typeof manifest.name === "string" && manifest.name !== ""
			? manifest.name
			: "package.json",
		manifest.afora,
		true,
		issues,
	);
	if (own) found.push(own);
	const unread: string[] = [];
	for (const name of directDependencies(manifest)) {
		const file = join(realRoot, "node_modules", name, "package.json");
		const real = await realpath(file).catch(() => undefined);
		// Not installed, or linked from outside the project: not read.
		if (real === undefined || !isInside(realRoot, real)) {
			unread.push(name);
			continue;
		}
		const pkg = await readJson(real);
		if (pkg === undefined || "invalid" in pkg || !isRecord(pkg.value)) continue;
		const field = fieldOf(name, pkg.value.afora, false, issues);
		if (field) found.push(field);
	}
	const result = {
		providers: [] as Json[],
		stages: [] as Json[],
		policies: [] as Json[],
		services: [] as Json[],
		formulas: [] as Json[],
		queues: [] as Json[],
	};
	for (const key of CATALOG_KEYS) {
		const byName = new Map<string, Set<string>>();
		for (const item of found) {
			for (const entry of item.entries[key]) {
				const name = entry.name as string;
				const packages = byName.get(name) ?? new Set<string>();
				packages.add(item.package);
				byName.set(name, packages);
			}
		}
		for (const [name, packages] of byName) {
			if (packages.size < 2) continue;
			const list = [...packages];
			issues.push(
				issue(
					[],
					CODES[key],
					`${key}: "${name}" is declared by ${list.slice(0, -1).join(", ")} and ${list.at(-1)}; give the one to use with ${CATALOG_FLAGS[key]}.`,
				),
			);
		}
		for (const item of found) {
			for (const entry of item.entries[key]) {
				if ((byName.get(entry.name as string)?.size ?? 0) < 2)
					result[key].push(entry);
			}
		}
	}
	return {
		...(result as unknown as DiscoveredCatalog),
		issues,
		...(unread.length === 0 ? {} : { unread }),
	};
}

/** A discovered entry that an entry given by flag replaced. */
export interface ReplacedEntry {
	readonly kind: CatalogKey;
	readonly name: string;
	readonly package: string;
}

/**
 * The catalogs of `given` (the flags) added to those `discovered`: an entry
 * given by flag wins over a discovered one of the same name, which is listed
 * in `replaced` so the command can say so.
 */
export function mergeCatalogs(
	discovered:
		| (CodegenOptions & { readonly unread?: readonly string[] })
		| undefined,
	given: CodegenOptions,
): { readonly options: CodegenOptions; readonly replaced: ReplacedEntry[] } {
	const replaced: ReplacedEntry[] = [];
	const options: Record<string, readonly unknown[]> = {};
	for (const key of CATALOG_KEYS) {
		const flagged = (given[key] ?? []) as unknown as readonly Json[];
		const names = new Set(
			flagged
				.map((entry) => (isRecord(entry) ? entry.name : undefined))
				.filter((name): name is string => typeof name === "string"),
		);
		const kept: Json[] = [];
		for (const entry of (discovered?.[key] ??
			[]) as unknown as readonly Json[]) {
			if (names.has(entry.name as string)) {
				replaced.push({
					kind: key,
					name: entry.name as string,
					package: String(entry.package),
				});
			} else kept.push(entry);
		}
		const all = [...kept, ...flagged];
		if (all.length > 0 || given[key] !== undefined) options[key] = all;
	}
	if (discovered?.unread !== undefined) {
		options.formulas ??= [];
		keepUnread(
			options.formulas as readonly FormulaCatalogEntry[],
			discovered.unread,
		);
	}
	return { options: options as CodegenOptions, replaced };
}

/** The line a command prints for an entry a flag replaced. */
export const replacedLine = (entry: ReplacedEntry): string =>
	`${CATALOG_FLAGS[entry.kind]}: "${entry.name}" replaces the one of ${entry.package}.`;
