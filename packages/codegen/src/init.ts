import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { withCodexServer } from "./codex-config";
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

/** The MCP server an agent starts for the project. */
const SERVER = { command: "bunx", args: ["@afora/mcp", "--project", "."] };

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

/** The text of `path` under `root`, `undefined` when it does not exist. */
async function current(absolute: string): Promise<string | undefined> {
	const stats = await lstat(absolute).catch(() => undefined);
	if (!stats) return undefined;
	if (!stats.isFile()) throw new Error("is not a regular file");
	return readFile(absolute, "utf8");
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
 * resolves outside the project (a symlink, `..`) is refused.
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
			owned: readonly unknown[] = [],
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
			if (same(inner[key], value)) return text;
			const ours = owned.some((value) => same(inner[key], value));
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

	const mcpEntry = jsonEntry(
		"mcpServers",
		"afora",
		SERVER,
		'mcpServers "afora"',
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
			withCodexServer(text, SERVER, force),
		);
	}
	if (agents.includes("codex") || agents.includes("agents")) {
		await plan("AGENTS.md", instructionFile());
	}

	const script = checkScriptOf(options.app, command);
	await plan("package.json", (text) => {
		if (text === undefined) {
			return `${JSON.stringify({ private: true, scripts: { [SCRIPT]: script } }, null, "\t")}\n`;
		}
		// A script init wrote with another binary of afora is its own to rewrite.
		return jsonEntry(
			"scripts",
			SCRIPT,
			script,
			`the script "${SCRIPT}"`,
			COMMANDS.map((other) => checkScriptOf(options.app, other)),
		)(text);
	});

	return { changes, refused };
}

/** Writes a plan; nothing when it refuses a file or a path moved outside the project. */
export async function applyPlan(root: string, plan: InitPlan): Promise<void> {
	if (plan.refused.length > 0) return;
	const writes: { absolute: string; contents: string }[] = [];
	for (const change of plan.changes) {
		if (change.action === "unchanged") continue;
		// Checked again right before writing, as the tree may have moved.
		const confined = await targetOf(root, change.path);
		if (!confined.ok) throw new Error(`${change.path}: ${confined.reason}`);
		if (confined.absolute !== change.absolute) {
			throw new Error(`${change.path}: changed while init ran; run it again`);
		}
		writes.push({ absolute: confined.absolute, contents: change.contents });
	}
	for (const { absolute, contents } of writes) {
		await mkdir(dirname(absolute), { recursive: true });
		await writeFile(absolute, contents, "utf8");
	}
}
