import { existsSync, constants as fs } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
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
import { type McpServer, withCodexServer } from "./codex-config";
import { AGENT_INSTRUCTIONS } from "./instructions";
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
	if (resolve(root) === resolve(home)) return [];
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

/** Whether `root` has no project yet: only then does init write a tsconfig.json. */
export async function isEmptyFolder(root: string): Promise<boolean> {
	return (await readdir(root)).every((name) => BEFORE_A_PROJECT.has(name));
}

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

/** `text` with its afora block replaced (or added at the end); `undefined` when the markers are broken. */
function withBlock(text: string): string | undefined {
	const begin = text.indexOf(BEGIN);
	const end = text.indexOf(END);
	if (begin === -1 && end === -1) {
		const separator =
			text === "" || text.endsWith("\n\n")
				? ""
				: text.endsWith("\n")
					? "\n"
					: "\n\n";
		return `${text}${separator}${BLOCK}`;
	}
	if (begin === -1 || end === -1 || end < begin) return undefined;
	const after = text.slice(end + END.length).replace(/^\r?\n/, "");
	return `${text.slice(0, begin)}${BLOCK}${after}`;
}

/** The indentation of a JSON text: a tab, or its number of spaces (a tab by default). */
function indentOf(text: string): string | number {
	const line = text.split("\n")[1] ?? "";
	const match = line.match(/^(\t|\s+)/);
	if (!match) return "\t";
	return match[1] === "\t" ? "\t" : (match[1] as string).length;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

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
		next: (text: string | undefined) => string | { refuse: string },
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
		const result = next(text);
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
		});
	};

	/** A JSON file whose key `key` of the object at `parent` this command owns. */
	const jsonEntry =
		(
			parent: string,
			key: string,
			value: unknown,
			label: string,
			own: {
				/** Values left as they are. */
				readonly keep?: readonly unknown[];
				/** Values replaced without `force`. */
				readonly replace?: readonly unknown[];
			} = {},
		) =>
		(text: string | undefined) => {
			if (text === undefined) {
				return `${JSON.stringify({ [parent]: { [key]: value } }, null, "\t")}\n`;
			}
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {
				return { refuse: "is not valid JSON; fix it, then run init again" };
			}
			if (!isObject(json)) return { refuse: "is not a JSON object" };
			const inner = json[parent] ?? {};
			if (!isObject(inner)) return { refuse: `"${parent}" is not an object` };
			const among = (values: readonly unknown[] = []) =>
				values.some((item) => same(inner[key], item));
			if (same(inner[key], value) || among(own.keep)) return text;
			const ours = among(own.replace);
			if (inner[key] !== undefined && !ours && !force) {
				return {
					refuse: `${label} is already set to something else; pass --force to replace it`,
				};
			}
			const merged = { ...json, [parent]: { ...inner, [key]: value } };
			return `${JSON.stringify(merged, null, indentOf(text))}\n`;
		};

	const instructionFile =
		(head = "") =>
		(text: string | undefined) => {
			const next = withBlock(text ?? head);
			return (
				next ?? {
					refuse:
						"has an afora:begin or afora:end marker without the other; fix the markers",
				}
			);
		};

	const servers = serversOf(options.path ?? process.env.PATH ?? "");
	const mcpEntry = jsonEntry(
		"mcpServers",
		"afora",
		servers.write,
		'mcpServers "afora"',
		servers,
	);
	const { agents } = options;
	if (agents.includes("claude")) {
		await plan(".mcp.json", mcpEntry);
		await plan("CLAUDE.md", instructionFile());
	}
	if (agents.includes("cursor")) {
		await plan(".cursor/mcp.json", mcpEntry);
		await plan(".cursor/rules/afora.mdc", instructionFile(CURSOR_RULE_HEAD));
	}
	if (agents.includes("codex")) {
		await plan(".codex/config.toml", (text) =>
			withCodexServer(text, servers.write, force, servers),
		);
	}
	if (agents.includes("codex") || agents.includes("agents")) {
		await plan("AGENTS.md", instructionFile());
	}

	const empty = await isEmptyFolder(root);
	await plan("package.json", (text) => {
		if (text === undefined) {
			const script = checkScriptOf(options.app, command);
			return `${JSON.stringify({ private: true, scripts: { [SCRIPT]: script } }, null, "\t")}\n`;
		}
		// A script init wrote, with any binary of afora and any application, is
		// its own to rewrite; the application it names stays unless one is given.
		const written = scriptOf(text);
		const own = ownScript(written);
		return jsonEntry(
			"scripts",
			SCRIPT,
			checkScriptOf(options.app ?? own?.app, command),
			`the script "${SCRIPT}"`,
			own ? { replace: [written] } : {},
		)(text);
	});
	if (empty) {
		await plan(
			"tsconfig.json",
			() => `${JSON.stringify(TSCONFIG, null, "\t")}\n`,
		);
	}

	return { changes, refused };
}

/**
 * Writes a plan; nothing when it refuses a file or a path moved outside the
 * project. `done` takes each change once it holds on disk, so that a write
 * that fails is never told as done.
 */
export async function applyPlan(
	root: string,
	plan: InitPlan,
	done: (change: InitChange) => void = () => {},
): Promise<void> {
	if (plan.refused.length > 0) return;
	for (const change of plan.changes) {
		if (change.action === "unchanged") continue;
		// Checked again right before writing, as the tree may have moved.
		const confined = await targetOf(root, change.path);
		if (!confined.ok) throw new Error(`${change.path}: ${confined.reason}`);
		if (confined.absolute !== change.absolute) {
			throw new Error(`${change.path}: changed while init ran; run it again`);
		}
	}
	for (const change of plan.changes) {
		if (change.action !== "unchanged") {
			try {
				await mkdir(dirname(change.absolute), { recursive: true });
				await writeFile(change.absolute, change.contents, "utf8");
			} catch (error) {
				throw new Error(
					`${change.path}: could not be written (${(error as NodeJS.ErrnoException).code ?? String(error)}); the files told before it are`,
				);
			}
		}
		done(change);
	}
}
