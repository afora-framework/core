import { existsSync, constants as fs } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import {
	delimiter,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import { codexConfigOf, type McpServer, withCodexServer } from "./codex-config";
import { AGENT_INSTRUCTIONS } from "./instructions";
import { JsonRefusal, jsonValue, withJsonValue } from "./json-edit";
import { confinePath } from "./write";

/** The clients `init --agent` sets up. */
export const AGENTS = ["claude", "agents", "cursor", "codex"] as const;
export type Agent = (typeof AGENTS)[number];

/** What tells that a project uses a client: the file or directory it reads. */
export const AGENT_FILES: Readonly<Record<Agent, string>> = {
	claude: "CLAUDE.md",
	agents: "AGENTS.md",
	cursor: ".cursor",
	codex: ".codex",
};

/**
 * The clients the files of `root` tell, in the order of `AGENTS`. Codex
 * reads AGENTS.md, so `codex` stands for both. The home directory holds the
 * settings of the user, not of a project: nothing is detected there.
 */
export async function detectAgents(
	root: string,
	home: string = homedir(),
): Promise<Agent[]> {
	// By their real paths: either may be spelled through a link.
	const real = (path: string) => realpath(path).catch(() => resolve(path));
	if ((await real(root)) === (await real(home))) return [];
	const found: Agent[] = [];
	for (const agent of AGENTS) {
		const stats = await lstat(resolve(root, AGENT_FILES[agent])).catch(
			() => undefined,
		);
		if (stats) found.push(agent);
	}
	return found.includes("codex")
		? found.filter((agent) => agent !== "agents")
		: found;
}

export interface InitOptions {
	/** The clients to set up, in one plan: a refusal of one writes nothing for any. */
	readonly agents: readonly Agent[];
	/** Replace what the command owns even when it was changed by hand. */
	readonly force?: boolean;
	/** `src/app.ts#App`: the application `schema check` reads in the `afora:check` script. */
	readonly app?: string;
	/**
	 * The command the `afora:check` script runs:
	 * `afora-codegen` by default. A project that lists `@afora/cli` in its
	 * package.json gets `afora`, whatever is given, since with an isolated
	 * linker it has no other binary of afora.
	 */
	readonly command?: string;
	/** Where the command of the MCP entry is looked for: the `PATH` by default. */
	readonly path?: string;
}

/** One file `init` writes, and how. */
interface InitChange {
	readonly path: string;
	/** Where it is written: the path, or the target of a link inside the project. */
	readonly absolute: string;
	readonly action: "create" | "update" | "unchanged";
	readonly contents: string;
	/** What `init` sets in it, without the text of the user around it. */
	readonly sets: string;
	/** The text it had when it was read; `undefined` when it was not there. */
	readonly before: string | undefined;
}

export interface InitPlan {
	readonly changes: readonly InitChange[];
	/** When not empty, nothing may be written. */
	readonly refused: readonly {
		readonly path: string;
		readonly reason: string;
	}[];
}

const BEGIN =
	"<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->";
const END = "<!-- afora:end -->";

/** The MCP server an agent starts for the project, with Bun and with Node: both are entries of init. */
const SERVERS: readonly McpServer[] = [
	{ command: "bunx", args: ["@afora/mcp", "--project", "."] },
	{ command: "npx", args: ["-y", "@afora/mcp", "--project", "."] },
];

/** The entries of init, told by what `path` (a `PATH`) has. */
interface Servers {
	/** The one to write. */
	readonly write: McpServer;
	/** Those left as they are: they run here. */
	readonly keep: readonly McpServer[];
	/** Those replaced without `force`: init's own, which do not run here. */
	readonly replace: readonly McpServer[];
}

/**
 * Bun's entry when `bunx` is on `path`, else Node's when `npx` is. With
 * neither, what runs cannot be told: Bun's is written, and either is kept.
 */
function serversOf(path: string): Servers {
	const runs = ({ command }: McpServer) =>
		path
			.split(delimiter)
			.some(
				(dir) =>
					dir !== "" &&
					["", ".exe", ".cmd"].some((end) =>
						existsSync(join(dir, `${command}${end}`)),
					),
			);
	const running = SERVERS.filter(runs);
	const keep = running.length > 0 ? running : SERVERS;
	return {
		write: keep[0] as McpServer,
		keep,
		replace: SERVERS.filter((server) => !keep.includes(server)),
	};
}

/** What an empty folder may hold: the files of a new repository, and those of the clients. */
const BEFORE_A_PROJECT = new Set([
	".git",
	".gitignore",
	".gitattributes",
	".DS_Store",
	"README.md",
	"LICENSE",
	".mcp.json",
	...Object.values(AGENT_FILES),
]);

/** What a package manager leaves beside the package.json of a first install. */
const INSTALLED = new Set([
	"node_modules",
	"bun.lock",
	"bun.lockb",
	"package-lock.json",
	"pnpm-lock.yaml",
	"yarn.lock",
]);

/** The tsconfig.json of a new project: the generated code type-checks with it, on Bun and Node. */
const TSCONFIG = {
	compilerOptions: {
		target: "ESNext",
		module: "Preserve",
		moduleResolution: "bundler",
		moduleDetection: "force",
		allowImportingTsExtensions: true,
		verbatimModuleSyntax: true,
		noEmit: true,
		strict: true,
		skipLibCheck: true,
	},
	include: ["src"],
};
const TSCONFIG_TEXT = `${JSON.stringify(TSCONFIG, null, "\t")}\n`;

/** The script `init` owns in `package.json`: never the project's own `check`. */
const SCRIPT = "afora:check";

/** What an `--app` may hold to be quoted safely in a script, on any shell. */
export const APP_REFERENCE = /^[A-Za-z0-9_./@-]+#[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The `afora:check` script: the checks CI runs, `generate --check` failing on drift. */
function checkScriptOf(app: string | undefined, command: string): string {
	return [
		`${command} check`,
		`${command} generate --check`,
		...(app ? [`${command} schema check "${app}"`] : []),
	].join(" && ");
}

/** The binaries of afora a script of `init` may run: what it wrote with one, it may rewrite with another. */
const COMMANDS = ["afora", "afora-codegen"];

/** Whether init wrote `script`, and the application it names, if any. */
function ownScript(
	script: unknown,
): { readonly app: string | undefined } | undefined {
	if (typeof script !== "string") return undefined;
	const app = script.match(/ schema check "([^"]*)"$/)?.[1];
	if (app !== undefined && !APP_REFERENCE.test(app)) return undefined;
	return COMMANDS.some((command) => script === checkScriptOf(app, command))
		? { app }
		: undefined;
}

/** Whether the package.json `text` lists `@afora/cli` as a dependency. */
function listsCli(text: string | undefined): boolean {
	if (text === undefined) return false;
	try {
		const json = JSON.parse(text) as Record<string, unknown>;
		return ["dependencies", "devDependencies"].some((key) => {
			const deps = json[key];
			return isObject(deps) && Object.hasOwn(deps, "@afora/cli");
		});
	} catch {
		return false;
	}
}

/** The `afora:check` script of a package.json text; `undefined` for none, or a text `init` refuses. */
function scriptOf(text: string): unknown {
	try {
		const { scripts } = JSON.parse(text) as Record<string, unknown>;
		return isObject(scripts) ? scripts[SCRIPT] : undefined;
	} catch {
		return undefined;
	}
}

/** The packages `afora init` installs. */
const PACKAGES = new Set([
	"@afora/core",
	"typebox",
	"@afora/cli",
	"@afora/mcp",
	"typescript",
]);

/** Whether a package.json holds what `init` and its install wrote, and nothing else. */
function isOwnManifest(text: string): boolean {
	try {
		const { private: hidden, scripts, ...rest } = JSON.parse(text);
		return (
			hidden === true &&
			isObject(scripts) &&
			Object.keys(scripts).length === 1 &&
			ownScript(scripts[SCRIPT]) !== undefined &&
			Object.entries(rest).every(
				([key, value]) =>
					// Corepack and pnpm write the first one.
					key === "packageManager" ||
					((key === "dependencies" || key === "devDependencies") &&
						isObject(value) &&
						Object.keys(value).every((name) => PACKAGES.has(name))),
			)
		);
	} catch {
		return false;
	}
}

/**
 * What tells a project that `init` started from one that was there: in the
 * first, `init` writes a tsconfig.json and TypeScript is installed, also by a
 * later run when the first install failed or was skipped.
 */
async function startOf(root: string): Promise<{
	/** Nothing but what `init` writes is there, and no tsconfig.json. */
	readonly lacksTsconfig: boolean;
	readonly started: boolean;
}> {
	const read = (path: string) =>
		readFile(resolve(root, path), "utf8").catch(() => undefined);
	const names = await readdir(root);
	const has = (name: string) => names.includes(name);
	const manifest = has("package.json") ? await read("package.json") : undefined;
	const own = manifest !== undefined && isOwnManifest(manifest);
	if (has("tsconfig.json")) {
		return {
			lacksTsconfig: false,
			started: own || (await read("tsconfig.json")) === TSCONFIG_TEXT,
		};
	}
	const empty = names.every(
		(name) =>
			BEFORE_A_PROJECT.has(name) ||
			(own && (name === "package.json" || INSTALLED.has(name))),
	);
	return { lacksTsconfig: empty, started: empty };
}

/** Whether `root` is a project that `init` starts, or started: an empty folder, or what it made of one. */
export const isStartedByInit = async (root: string): Promise<boolean> =>
	(await startOf(root)).started;

/** The block of instructions, the same in every file: a heading and one item per line. */
const BLOCK = `${BEGIN}\n## afora\n${AGENT_INSTRUCTIONS.map((line) => `- ${line}\n`).join("")}${END}\n`;

const CURSOR_RULE_HEAD = `---
description: How to change the afora application of this project
alwaysApply: true
---

`;

/**
 * Where `path` under `root` is written: `confinePath`, except that a link
 * whose real path is inside the project (`CLAUDE.md -> AGENTS.md`) is
 * followed to its target. A link that leaves the project, or leads nowhere,
 * is refused.
 */
async function targetOf(
	root: string,
	path: string,
): Promise<
	| { readonly ok: true; readonly absolute: string }
	| { readonly ok: false; readonly reason: string }
> {
	const confined = await confinePath(root, path).catch(() => ({
		ok: false as const,
		reason: "is a symbolic link to nothing",
	}));
	if (confined.ok || confined.reason !== "is a symbolic link") return confined;
	const real = await realpath(resolve(root, path)).catch(() => undefined);
	if (real === undefined) {
		return { ok: false, reason: "is a symbolic link to nothing" };
	}
	const inside = relative(await realpath(root), real);
	if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
		return { ok: false, reason: "resolves outside the project (symlink)" };
	}
	// The target is held to the same rules: a regular path of the project.
	return confinePath(root, inside);
}

/** The text of a file, `undefined` when it does not exist; throws when it is not UTF-8 text. */
async function current(absolute: string): Promise<string | undefined> {
	const stats = await lstat(absolute).catch(() => undefined);
	if (!stats) return undefined;
	if (!stats.isFile()) throw new Error("is not a regular file");
	const bytes = await readFile(absolute);
	let text: string;
	try {
		// The byte order mark is kept: it is the user's.
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		throw new Error("is not UTF-8");
	}
	// UTF-16 without a mark decodes, with a NUL beside each ASCII letter.
	if (text.includes("\0")) throw new Error("is not UTF-8");
	return text;
}

/** Why `absolute`, under `root`, could not be written; `undefined` when it can be. */
async function unwritable(
	root: string,
	absolute: string,
	exists: boolean,
): Promise<string | undefined> {
	const can = (path: string, mode: number) =>
		access(path, mode).then(
			() => true,
			() => false,
		);
	// One that is there can be written in place, whatever its directory takes.
	if (exists) {
		return (await can(absolute, fs.W_OK)) ? undefined : "is not writable";
	}
	// The deepest directory that is there: the others are made in it.
	for (let dir = dirname(absolute); ; dir = dirname(dir)) {
		const stats = await stat(dir).catch(() => undefined);
		if (!stats) {
			if (dirname(dir) === dir) return "is in no directory";
			continue;
		}
		if (!stats.isDirectory()) {
			return `is in ${relative(root, dir)}, which is not a directory`;
		}
		return (await can(dir, fs.W_OK | fs.X_OK))
			? undefined
			: "is in a directory that is not writable";
	}
}

/** The markers that are alone on their line: where each starts, and whether it is `marker` as `init` writes it. */
function markersOf(text: string, start: string, marker: string) {
	const found: { readonly at: number; readonly exact: boolean }[] = [];
	let at = 0;
	for (const line of text.split("\n")) {
		const alone = line.trim();
		if (
			alone.startsWith(start) &&
			alone.endsWith("-->") &&
			!alone.slice(0, -3).includes("-->")
		) {
			found.push({ at: at + line.indexOf(start), exact: alone === marker });
		}
		at += line.length + 1;
	}
	return found;
}

/** `text` with its afora block replaced (or added at the end); `undefined` unless its markers are none or one pair, in order. */
function withBlock(text: string): string | undefined {
	// An edited marker counts too; one named within a line is text.
	const begins = markersOf(text, "<!-- afora:begin", BEGIN);
	const ends = markersOf(text, "<!-- afora:end", END);
	if (begins.length === 0 && ends.length === 0) {
		const separator =
			text === "" || text.endsWith("\n\n")
				? ""
				: text.endsWith("\n")
					? "\n"
					: "\n\n";
		return `${text}${separator}${BLOCK}`;
	}
	const [begin, end] = [begins[0], ends[0]];
	if (
		begins.length !== 1 ||
		ends.length !== 1 ||
		!begin?.exact ||
		!end?.exact ||
		end.at < begin.at ||
		// What is between them is replaced: with another marker there, however
		// it is written, it is not known to be only the block.
		text.slice(begin.at + BEGIN.length, end.at).includes("<!-- afora:")
	) {
		return undefined;
	}
	const after = text.slice(end.at + END.length).replace(/^\r?\n/, "");
	return `${text.slice(0, begin.at)}${BLOCK}${after}`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `entry` starts `server`, whatever else it sets and in any order. */
const runsServer = (entry: unknown, { command, args }: McpServer) =>
	isCommand(entry) &&
	entry.command === command &&
	JSON.stringify(entry.args) === JSON.stringify(args);

/** Whether an MCP entry is a command, not a server reached by URL. */
const isCommand = (entry: unknown): entry is Record<string, unknown> =>
	isObject(entry) &&
	entry.url === undefined &&
	(entry.type === undefined || entry.type === "stdio");

type Next = string | { readonly refuse: string };

/** What `init` does to a file that is there: `edit` may throw a `JsonRefusal`. */
const editing =
	(edit: (text: string) => Next) =>
	(text: string): Next => {
		try {
			return edit(text);
		} catch (error) {
			if (error instanceof JsonRefusal) return { refuse: error.message };
			throw error;
		}
	};

const changedByHand = (label: string) => ({
	refuse: `${label} is already set to something else; pass --force to replace it`,
});

const json = (value: unknown) => `${JSON.stringify(value, null, "\t")}\n`;

/**
 * What `init` would write under `root`: the MCP entry of each client, its
 * instruction block and an `afora:check` script, merged into the
 * files that exist. Paths are fixed and checked with `confinePath`: one that
 * resolves outside the project (a symlink, `..`) is refused, as is one that
 * could not be written. An empty folder gets a `tsconfig.json` too.
 */
export async function initPlan(
	root: string,
	options: InitOptions,
): Promise<InitPlan> {
	const changes: InitChange[] = [];
	const refused: { path: string; reason: string }[] = [];
	const force = options.force === true;
	const command = listsCli(
		await readFile(resolve(root, "package.json"), "utf8").catch(
			() => undefined,
		),
	)
		? "afora"
		: (options.command ?? "afora-codegen");

	const plan = async (
		path: string,
		/** The whole file when it is not there. */
		created: string,
		/** What it is when it is there. */
		edited: (text: string) => Next,
		sets = created,
	) => {
		const confined = await targetOf(root, path);
		if (!confined.ok) {
			refused.push({ path, reason: confined.reason });
			return;
		}
		let text: string | undefined;
		try {
			text = await current(confined.absolute);
		} catch (error) {
			refused.push({
				path,
				reason: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		const result = text === undefined ? created : edited(text);
		if (typeof result !== "string") {
			refused.push({ path, reason: result.refuse });
			return;
		}
		const reason =
			text === result
				? undefined
				: await unwritable(
						await realpath(root),
						confined.absolute,
						text !== undefined,
					);
		if (reason !== undefined) {
			refused.push({ path, reason });
			return;
		}
		changes.push({
			path,
			absolute: confined.absolute,
			action:
				text === undefined
					? "create"
					: text === result
						? "unchanged"
						: "update",
			contents: result,
			sets: text === undefined ? created : sets,
			before: text,
		});
	};

	const servers = serversOf(options.path ?? process.env.PATH ?? "");
	const planJson = async (path: string) => {
		const at = ["mcpServers", "afora"];
		const { command, args } = servers.write;
		await plan(
			path,
			json({ mcpServers: { afora: servers.write } }),
			editing((text) => {
				const entry = jsonValue(text, at);
				const runs = (server: McpServer) => runsServer(entry, server);
				if (servers.keep.some(runs)) return text;
				if (entry !== undefined && !force && !servers.replace.some(runs)) {
					return changedByHand('mcpServers "afora"');
				}
				// The rest of a command is the user's: its env, its type, its cwd.
				if (isCommand(entry)) {
					return withJsonValue(
						withJsonValue(text, [...at, "command"], command),
						[...at, "args"],
						args,
					);
				}
				const env = isObject(entry) ? entry.env : undefined;
				return withJsonValue(text, at, {
					command,
					args,
					...(isObject(env) ? { env } : {}),
				});
			}),
		);
	};
	const planInstructions = (path: string, head = "") =>
		plan(
			path,
			`${head}${BLOCK}`,
			(text) =>
				withBlock(text) ?? {
					refuse:
						"has an afora:begin or afora:end marker that is not one pair, in order, each alone on its line; fix the markers",
				},
			BLOCK,
		);

	const { agents } = options;
	if (agents.includes("claude")) {
		await planJson(".mcp.json");
		await planInstructions("CLAUDE.md");
	}
	if (agents.includes("cursor")) {
		await planJson(".cursor/mcp.json");
		await planInstructions(".cursor/rules/afora.mdc", CURSOR_RULE_HEAD);
	}
	if (agents.includes("codex")) {
		await plan(".codex/config.toml", codexConfigOf(servers.write), (text) =>
			withCodexServer(text, servers.write, force, servers),
		);
	}
	if (agents.includes("codex") || agents.includes("agents")) {
		await planInstructions("AGENTS.md");
	}

	const { lacksTsconfig } = await startOf(root);
	const written = scriptOf(
		(await readFile(resolve(root, "package.json"), "utf8").catch(
			() => undefined,
		)) ?? "",
	);
	// A script init wrote, with any binary of afora and any application, is
	// its own to rewrite; the application it names stays unless one is given.
	const own = ownScript(written);
	const script = checkScriptOf(options.app ?? own?.app, command);
	await plan(
		"package.json",
		json({ private: true, scripts: { [SCRIPT]: script } }),
		editing((text) => {
			const at = ["scripts", SCRIPT];
			const value = jsonValue(text, at);
			if (value === script) return text;
			return value === undefined || ownScript(value) || force
				? withJsonValue(text, at, script)
				: changedByHand(`the script "${SCRIPT}"`);
		}),
		json({ scripts: { [SCRIPT]: script } }),
	);
	if (lacksTsconfig) {
		await plan("tsconfig.json", TSCONFIG_TEXT, (text) => text);
	}

	return { changes, refused };
}

/**
 * Throws unless `change.path` still leads where it did, to the text the plan
 * was made from (or to the one it gives, when two paths lead to one file).
 */
async function unmoved(root: string, change: InitChange): Promise<void> {
	const confined = await targetOf(root, change.path);
	if (!confined.ok) throw new Error(`${change.path}: ${confined.reason}`);
	const text = await current(change.absolute).catch(() => null);
	if (
		confined.absolute !== change.absolute ||
		(text !== change.before && text !== change.contents)
	) {
		throw new Error(`${change.path}: changed while init ran; run it again`);
	}
}

/** What a directory, or a file mounted alone, answers when a file may be written but not replaced. */
const NOT_REPLACED = new Set(["EACCES", "EPERM", "EBUSY"]);

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/**
 * Writes a change beside its target, then renames it over it, so that the
 * target is at any time the old file or the new one, whole. Where only the
 * file itself may be written, it is written in place; a write in place that
 * fails leaves the whole new text beside it, or puts the old one back.
 */
async function replace(root: string, change: InitChange): Promise<void> {
	const { absolute, contents, path } = change;
	const name = `.afora-${globalThis.crypto.randomUUID()}.tmp`;
	const beside = join(dirname(absolute), name);
	const failed = (error: unknown, left = "") => {
		throw new Error(
			`${path}: could not be written (${codeOf(error) ?? String(error)})${left}; the files told before it are`,
		);
	};
	/** Writes in place when `error` allows it; `lost` handles a write that fails there. */
	const inPlace =
		(lost: (error: unknown) => unknown) => async (error: unknown) => {
			if (!NOT_REPLACED.has(codeOf(error) ?? "")) failed(error);
			await unmoved(root, change);
			await writeFile(absolute, contents, "utf8").catch(lost);
		};
	await mkdir(dirname(absolute), { recursive: true }).catch(failed);
	const stats = await stat(absolute).catch(() => undefined);
	const mode = stats ? stats.mode & 0o7777 : 0o666;
	// Exclusive: it never opens, or follows, what is there.
	const file = await open(beside, "wx", mode).catch(
		inPlace(async (error) => {
			if (change.before !== undefined) {
				await writeFile(absolute, change.before, "utf8").catch(() =>
					failed(
						error,
						"; it is cut short, and its old text could not be put back",
					),
				);
			}
			failed(error);
		}),
	);
	if (!file) return;
	let keep = false;
	try {
		try {
			await file.writeFile(contents, "utf8");
			// What the umask took from the mode; some file systems have none to set.
			if (stats) await file.chmod(mode).catch(() => {});
			await file.sync();
		} catch (error) {
			failed(error);
		} finally {
			await file.close();
		}
		await unmoved(root, change);
		await rename(beside, absolute).catch(
			inPlace((error) => {
				keep = true;
				failed(error, `; its whole new text is in ${name}, beside it`);
			}),
		);
	} finally {
		// Not there any more once renamed.
		if (!keep) await rm(beside, { force: true }).catch(() => {});
	}
}

/**
 * Writes a plan; nothing when it refuses a file, or when one moved or changed
 * since it was read. `done` takes each change once it holds on disk, so that
 * a write that fails is never told as done.
 */
export async function applyPlan(
	root: string,
	plan: InitPlan,
	done: (change: InitChange) => void = () => {},
): Promise<void> {
	if (plan.refused.length > 0) return;
	for (const change of plan.changes) {
		if (change.action !== "unchanged") await unmoved(root, change);
	}
	for (const change of plan.changes) {
		if (change.action !== "unchanged") await replace(root, change);
		done(change);
	}
}
