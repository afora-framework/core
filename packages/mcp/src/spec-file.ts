import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	boundaryIssues,
	type CheckedSpec,
	COLLECTION_KEYS,
	type CodegenOptions,
	checkFormulaLock,
	checkSpec,
	confinePath,
	discoverCatalog,
	type EventPolicyCatalogEntry,
	lockFileOf,
	mergeCatalogs,
	type ProviderCatalogEntry,
	projectBoundaryIssues,
	type ReplacedEntry,
	type ResolvedSpec,
	referenceToPath,
	remoteDocumentsOfPin,
	remotePinPath,
	resolveExtended,
	type ServiceCatalogEntry,
	type Spec,
	type SpecIssue,
	SpecLoadError,
	type StageCatalogEntry,
} from "@afora/codegen";
import { Drafts } from "./drafts";
import { ToolError } from "./extract";
import type { Retrieval } from "./search-models";
import { checkCancelled } from "./turns";

const SPEC_FILE = "afora.json";

export interface Project {
	/** The real path of the project directory. */
	readonly root: string;
	/** `src/app.ts#App`: where to extract the spec from when there is no afora.json. */
	readonly app?: string;
	/** External providers `use` may name in the spec (`inMemory` is built in). */
	readonly providers?: readonly ProviderCatalogEntry[];
	/** External stages an output's `pipe` may name (`select` and `openapi` are built in). */
	readonly stages?: readonly StageCatalogEntry[];
	/** External event policies a command may name (`publishEvents` is built in). */
	readonly policies?: readonly EventPolicyCatalogEntry[];
	/** Service builders `services.<name>.use` may name (none is built in). */
	readonly services?: readonly ServiceCatalogEntry[];
	/** Formulas of packages an entity may list (those of `@afora/core` are built in). */
	readonly formulas?: CodegenOptions["formulas"];
	/** Whether the `"afora"` fields of the packages of the project are read, on each call (unless `false`). */
	readonly discover?: boolean;
	/** What `--embedder` and `--vector-store` name, loaded when a search first needs it. */
	readonly retrieval?: Retrieval;
	/** The contracts this server compiled and did not write yet. */
	readonly drafts?: Drafts;
	/**
	 * In a call that writes: the text of each spec file as it was first read,
	 * by its path, `undefined` when there was none. `writeSpec` refuses a file
	 * that is no longer so.
	 */
	readonly read?: Map<string, string | undefined>;
	/** Aborted when the client cancelled the call, or gave up on it. */
	readonly signal?: AbortSignal;
	/** In a call that writes: lets the next one start, once this one writes nothing more. */
	readonly leaveTurn?: () => void;
}

/** The catalogs of the project: those its packages declare, read now, and those given by flag. */
export interface ProjectCatalogs {
	readonly options: CodegenOptions;
	/** The problems of the discovered catalogs (a field that is not an object, a name two packages give...). */
	readonly issues: readonly SpecIssue[];
	/** The discovered entries an entry given by flag replaced. */
	readonly replaced: readonly ReplacedEntry[];
}

/**
 * The catalogs codegen gets for the project: the `"afora"` fields of the
 * packages it depends on, read again on each call so that a package
 * installed while the server runs is seen, with the flags added.
 */
export async function catalogsOf(project: Project): Promise<ProjectCatalogs> {
	const given: CodegenOptions = {
		...(project.providers ? { providers: project.providers } : {}),
		...(project.stages ? { stages: project.stages } : {}),
		...(project.policies ? { policies: project.policies } : {}),
		...(project.services ? { services: project.services } : {}),
		...(project.formulas ? { formulas: project.formulas } : {}),
	};
	if (project.discover === false)
		return { options: given, issues: [], replaced: [] };
	const discovered = await discoverCatalog(project.root);
	const { options, replaced } = mergeCatalogs(discovered, given);
	return { options, issues: discovered.issues, replaced };
}

/** What codegen needs from the project besides the spec. */
export async function codegenOptionsOf(
	project: Project,
): Promise<CodegenOptions> {
	return (await catalogsOf(project)).options;
}

/** The project directory, resolved; it must exist. */
export async function openProject(
	directory: string,
	app?: string,
	providers?: readonly ProviderCatalogEntry[],
	stages?: readonly StageCatalogEntry[],
	policies?: readonly EventPolicyCatalogEntry[],
	services?: readonly ServiceCatalogEntry[],
	discover = true,
	formulas?: CodegenOptions["formulas"],
): Promise<Project> {
	let root: string;
	try {
		root = await realpath(directory);
	} catch {
		throw new Error(`The project directory ${directory} does not exist.`);
	}
	return {
		root,
		drafts: new Drafts(),
		...(discover ? {} : { discover: false }),
		...(app ? { app } : {}),
		...(providers ? { providers } : {}),
		...(stages ? { stages } : {}),
		...(policies ? { policies } : {}),
		...(services ? { services } : {}),
		...(formulas ? { formulas } : {}),
	};
}

/** A spec file of the project: the root `afora.json` or one of the specs it extends. */
export interface SpecFile {
	/** Its real path, inside the project. */
	readonly absolute: string;
	/** Its path from the project directory, with `/`. */
	readonly path: string;
	/** Whether it is the root `afora.json`. */
	readonly isRoot: boolean;
}

/** The root `afora.json` of the project. */
function rootSpecFile(project: Project): SpecFile {
	return {
		absolute: join(project.root, SPEC_FILE),
		path: SPEC_FILE,
		isRoot: true,
	};
}

const insideOf = (root: string, path: string): boolean => {
	const rel = relative(root, path);
	return (
		rel === "" ||
		(rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
	);
};

/** Whether a path from the project goes through `node_modules` or `.git`. */
const inTooling = (path: string): boolean =>
	path
		.split(/[\\/]/)
		.some((part) => ["node_modules", ".git"].includes(part.toLowerCase()));

interface ChainNode {
	readonly file: SpecFile;
	/** The real paths of the specs it extends. */
	readonly children: string[];
}

/**
 * The root `afora.json` and every spec it extends, at any depth, by real
 * path. A reference resolves from the directory of the spec that holds it
 * (a package as Node would); a file that is not really inside the project,
 * through a link or not, is not part of the chain, nor what it extends.
 */
async function chainOf(project: Project): Promise<Map<string, ChainNode>> {
	const nodes = new Map<string, ChainNode>();
	const visit = async (
		file: string,
		isRoot: boolean,
	): Promise<string | undefined> => {
		const real = await realpath(file).catch(() => undefined);
		if (real === undefined || !insideOf(project.root, real)) return undefined;
		if (nodes.has(real)) return real;
		const node: ChainNode = {
			file: {
				absolute: real,
				path: relative(project.root, real).split(sep).join("/"),
				isRoot,
			},
			children: [],
		};
		nodes.set(real, node);
		let spec: unknown;
		try {
			spec = JSON.parse(await readFile(real, "utf8"));
		} catch {
			return real;
		}
		const refs = (spec as { extends?: unknown } | null)?.extends;
		for (const ref of Array.isArray(refs) ? refs : []) {
			if (typeof ref !== "string") continue;
			let next: string;
			try {
				next = referenceToPath(ref, real);
			} catch {
				continue;
			}
			const child = await visit(next, false);
			if (child !== undefined) node.children.push(child);
		}
		return real;
	};
	await visit(join(project.root, SPEC_FILE), true);
	return nodes;
}

/**
 * The spec a tool works on, from its `spec` (or `path`) argument: the root
 * `afora.json` when it is not given, else a path from the project directory
 * to the root or to a spec in its `extends` chain, at any depth, compared by
 * real path. Anything else is refused.
 */
export async function targetSpec(
	project: Project,
	arg: unknown,
	name = "spec",
): Promise<SpecFile> {
	const root = rootSpecFile(project);
	if (arg === undefined) return root;
	if (typeof arg !== "string") {
		throw new ToolError(
			`\`${name}\` must be the path, from the project directory, of afora.json or of a spec it extends.`,
		);
	}
	const refused = () =>
		new ToolError(
			`${JSON.stringify(arg)} is not the project's afora.json nor a spec it extends (at any depth): \`${name}\` names one of those only. A spec nobody extends is not part of this project's chain.`,
		);
	if (arg === "") throw refused();
	const absolute = resolve(project.root, arg);
	if (absolute === root.absolute) return root;
	const real = await realpath(absolute).catch(() => undefined);
	if (real === undefined) throw refused();
	const node = (await chainOf(project)).get(real);
	if (!node || inTooling(node.file.path)) throw refused();
	// An `extends` can name any file, but a tool writes afora.json files only.
	if (basename(node.file.path) !== SPEC_FILE) {
		throw new ToolError(
			`${JSON.stringify(arg)} is in the project's extends chain but is not an ${SPEC_FILE}: \`${name}\` names an ${SPEC_FILE} file only, and nothing else is read or written.`,
		);
	}
	return node.file;
}

/**
 * The specs of the chain that extend `target`, directly or through another
 * one (the root first): those a change to it can break.
 */
export async function dependentsOf(
	project: Project,
	target: SpecFile,
): Promise<SpecFile[]> {
	const nodes = await chainOf(project);
	const reaches = new Map<string, boolean>();
	const reach = (real: string, seen: Set<string>): boolean => {
		const known = reaches.get(real);
		if (known !== undefined) return known;
		if (seen.has(real)) return false;
		seen.add(real);
		const node = nodes.get(real);
		const result =
			node?.children.some(
				(child) => child === target.absolute || reach(child, seen),
			) ?? false;
		reaches.set(real, result);
		return result;
	};
	return [...nodes.entries()]
		.filter(
			([real]) => real !== target.absolute && reach(real, new Set<string>()),
		)
		.map(([, node]) => node.file);
}

/** An issue of a spec other than the one a tool worked on, with the file it is in. */
export type IssueOfSpec = SpecIssue & { readonly spec: string };

/**
 * The issues of the specs that extend `target` (the root among them), each
 * checked in its own chain: what a change to `target` broke in them.
 */
export async function dependentIssues(
	project: Project,
	target: SpecFile,
): Promise<IssueOfSpec[]> {
	if (target.isRoot) return [];
	const found: IssueOfSpec[] = [];
	for (const file of await dependentsOf(project, target)) {
		const spec = await readSpec(project, file).catch(() => undefined);
		if (spec === undefined) continue;
		const { issues } = await validateInProject(project, spec, file);
		found.push(...issues.map((issue) => ({ ...issue, spec: file.path })));
	}
	return found;
}

/** The spec on disk (the root afora.json by default), or undefined when there is none. */
export async function readSpec(
	project: Project,
	file: SpecFile = rootSpecFile(project),
): Promise<Spec | undefined> {
	const seen = (found: string | undefined) => {
		if (project.read && !project.read.has(file.path)) {
			project.read.set(file.path, found);
		}
	};
	if (!existsSync(file.absolute)) {
		seen(undefined);
		return undefined;
	}
	const confined = await confinePath(project.root, file.path);
	if (!confined.ok) {
		throw new ToolError(`${file.path} is ${confined.reason}.`);
	}
	let text: string;
	try {
		text = await readFile(confined.absolute, "utf8");
	} catch {
		throw new ToolError(`${file.path} cannot be read.`);
	}
	seen(text);
	try {
		return JSON.parse(text) as Spec;
	} catch {
		// Never the engine's message: it can quote the text of the file.
		throw new ToolError(`${file.path} is not valid JSON.`);
	}
}

/**
 * The contracts documents of the remotes of `spec`, from the pin beside its
 * file (\`afora.remotes.lock.json\`), which \`afora generate\` wrote: read
 * from the disk only, never from the network. A pin that is missing, stale
 * or edited is an issue that names \`afora generate\`.
 */
export async function remoteDocumentsOf(
	project: Project,
	file: SpecFile,
	spec: Spec,
): Promise<{
	readonly documents: Record<string, Record<string, unknown>>;
	readonly issues: SpecIssue[];
}> {
	const remotes = (spec as { remotes?: unknown }).remotes;
	if (typeof remotes !== "object" || remotes === null) {
		return { documents: {}, issues: [] };
	}
	const pinPath = remotePinPath(file.path);
	const confined = await confinePath(project.root, pinPath).catch(
		(error: unknown) => ({
			ok: false as const,
			reason: error instanceof Error ? error.message : String(error),
		}),
	);
	// A pin that is a link, or leaves the project, is refused for what it is.
	if (!confined.ok) {
		return {
			documents: {},
			issues: [
				{
					path: ["remotes"],
					code: "remote_pin",
					message: `refused ${pinPath}: ${confined.reason}. Nothing is read from it; replace it with the file afora generate writes.`,
				},
			],
		};
	}
	const text = existsSync(confined.absolute)
		? await readFile(confined.absolute, "utf8").catch(() => undefined)
		: undefined;
	return remoteDocumentsOfPin(
		remotes as NonNullable<Spec["remotes"]>,
		text,
		pinPath,
		"afora",
	);
}

/**
 * Writes the spec, tab-indented with its keys in a stable order. Confined to
 * the project. Refused when the file is not the one the call read: an editor
 * or another process changed it, and the write would undo that.
 */
export async function writeSpec(
	project: Project,
	spec: Spec,
	file: SpecFile = rootSpecFile(project),
): Promise<void> {
	const confined = await confinePath(project.root, file.path);
	if (!confined.ok) {
		throw new ToolError(
			`${file.path} is ${confined.reason}; it was not written.`,
		);
	}
	checkCancelled(project);
	await mkdir(dirname(confined.absolute), { recursive: true });
	if (project.read?.has(file.path)) {
		const now = existsSync(confined.absolute)
			? await readFile(confined.absolute, "utf8").catch(() => undefined)
			: undefined;
		if (now !== project.read.get(file.path)) {
			throw new ToolError(
				`${file.path} changed on disk during this call, so nothing was written. Read it again (afora_spec_read) and retry.`,
			);
		}
	}
	checkCancelled(project);
	await writeFile(
		confined.absolute,
		`${JSON.stringify(ordered(spec), null, "\t")}\n`,
	);
}

const TOP_ORDER = [
	"$schema",
	"version",
	"name",
	"extends",
	"output",
	"provider",
	"providers",
	"log",
	...COLLECTION_KEYS,
];

function ordered(spec: Spec): Spec {
	const source = spec as unknown as Record<string, unknown>;
	const keys = [
		...TOP_ORDER.filter((key) => key in source),
		...Object.keys(source).filter((key) => !TOP_ORDER.includes(key)),
	];
	return Object.fromEntries(
		keys.map((key) => [key, source[key]]),
	) as unknown as Spec;
}

/**
 * The specs `spec` extends, loaded from the project one entry at a time; an
 * entry that cannot be loaded becomes one `invalid_extends` issue on its index,
 * with the message of the loader.
 */
async function extendedOf(
	project: Project,
	spec: Spec,
	file: SpecFile,
	catalogs: CodegenOptions,
): Promise<{ extended: Record<string, ResolvedSpec>; issues: SpecIssue[] }> {
	const extended: Record<string, ResolvedSpec> = {};
	const issues: SpecIssue[] = [];
	const refs: unknown[] = Array.isArray(spec.extends) ? spec.extends : [];
	for (const [index, ref] of refs.entries()) {
		if (typeof ref !== "string") continue;
		try {
			Object.assign(
				extended,
				await resolveExtended({ ...spec, extends: [ref] }, file.absolute, {
					root: project.root,
					catalogs,
				}),
			);
		} catch (error) {
			if (!(error instanceof SpecLoadError)) throw error;
			issues.push({
				path: ["extends", index],
				code: "invalid_extends",
				// Paths in the project are given from its root (the loader
				// already does; the root itself is ".").
				message: error.message
					.split(`${project.root}${sep}`)
					.join("")
					.split(project.root)
					.join("."),
			});
		}
	}
	return { extended, issues };
}

/**
 * What `afora check` finds between the formulas `spec` applies and the lock
 * beside `file`: a lock that leads out of the project is not read.
 */
async function lockedIn(
	project: Project,
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
	file: SpecFile,
	options: CodegenOptions,
): Promise<ReturnType<typeof checkFormulaLock>> {
	const lock = lockFileOf(file.absolute);
	const shown = relative(project.root, lock);
	const confined = await confinePath(project.root, shown);
	if (!confined.ok) {
		return {
			issues: [
				{
					path: [],
					code: "invalid_lock",
					message: `${shown} is ${confined.reason}.`,
				},
			],
			warnings: [],
		};
	}
	const found = checkFormulaLock(lock, spec, extended, options, "afora");
	const told = (issue: SpecIssue): SpecIssue => ({
		...issue,
		message: issue.message.split(`${project.root}${sep}`).join(""),
	});
	return { issues: found.issues.map(told), warnings: found.warnings };
}

/**
 * Validates `spec` as the project's spec `file` (the root afora.json by
 * default), resolving what it extends from the directory of that file. What
 * it leaves out is derived first: the issues, warnings and notes are on `spec`
 * as given, which is what a tool writes, and the complete one comes back as
 * `complete`, which is what a tool reads the project from. A formula that is
 * not the one the lock accepted is an issue, as for `afora check`, except
 * with `lock: false`, for a tool that only reads what the spec says.
 */
export async function validateInProject(
	project: Project,
	spec: unknown,
	file: SpecFile = rootSpecFile(project),
	{ lock = true }: { readonly lock?: boolean } = {},
): Promise<{
	issues: SpecIssue[];
	/** What `specWarnings` finds: advice, which never makes the spec invalid. */
	warnings: SpecIssue[];
	/** What `deriveSpec` says of the commands it derived: what they serve, and what they leave out. */
	notes: readonly SpecIssue[];
	/** The specs it extends, complete. */
	extended: Readonly<Record<string, ResolvedSpec>>;
	/** `spec` with what it leaves out filled in: never written. */
	complete: Spec;
	derived: CheckedSpec["derived"];
}> {
	// The spec comes from an agent: nothing it names may leave the project. A
	// spec the root extends is held to the rules of one, from its directory.
	const boundary = file.isRoot
		? projectBoundaryIssues(spec, project.root)
		: boundaryIssues(spec, project.root, dirname(file.absolute));
	// A spec that extends a file outside the project is not followed there.
	const leaves = boundary.some((issue) => issue.path[0] === "extends");
	const catalogs = await catalogsOf(project);
	const loaded =
		typeof spec === "object" && spec !== null && !leaves
			? await extendedOf(project, spec as Spec, file, catalogs.options)
			: { extended: {}, issues: [] };
	// When what it extends could not be resolved (a spec that leaves the
	// project, as spelled, through a link or a package path, a cycle, a missing
	// file), the reason is told once, on the entry: neither the "not loaded" of
	// validateSpec nor the declarations missing for it.
	const failed = leaves || loaded.issues.length > 0;
	const checked = checkSpec(spec, loaded.extended, catalogs.options);
	const locked = lock
		? await lockedIn(project, spec, loaded.extended, file, catalogs.options)
		: { issues: [], warnings: [] };
	const issues = [
		...boundary,
		...catalogs.issues,
		...locked.issues,
		...checked.issues.filter(
			(issue) =>
				!failed ||
				(issue.code !== "unresolved_extends" && issue.code !== "unknown_type"),
		),
	];
	const known = new Set(
		issues.map((issue) => `${issue.code}@${issue.path.join(".")}`),
	);
	return {
		extended: checked.extended,
		complete: checked.spec,
		derived: checked.derived,
		warnings: [...checked.warnings, ...locked.warnings],
		notes: checked.notes,
		issues: [
			...issues,
			...loaded.issues.filter(
				(issue) => !known.has(`${issue.code}@${issue.path.join(".")}`),
			),
		],
	};
}
