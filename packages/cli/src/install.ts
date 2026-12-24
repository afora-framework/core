import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The package managers `afora init` installs with. */
const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/** The files that tell a package manager: its lockfile, or the workspace file only pnpm reads. */
const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["pnpm-lock.yaml", "pnpm"],
	["pnpm-workspace.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["package-lock.json", "npm"],
	["npm-shrinkwrap.json", "npm"],
];

/** The package manager `text` starts with, before `separator` (`pnpm@9.1.0`, `npm/11.4.2 ...`). */
function named(text: unknown, separator: string): PackageManager | undefined {
	if (typeof text !== "string") return undefined;
	const name = text.split(separator, 1)[0];
	return PACKAGE_MANAGERS.find((known) => known === name);
}

/** The package.json of `dir` as an object; empty when there is none to read. */
function manifestOf(dir: string): Record<string, unknown> {
	try {
		const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		return typeof json === "object" && json !== null ? json : {};
	} catch {
		return {};
	}
}

/**
 * The directories of the project in `cwd`: from it up to the root of its
 * repository. Outside a repository, `cwd` alone: what is above it is not
 * known to be of the project.
 */
function projectDirs(cwd: string): string[] {
	const dirs: string[] = [];
	for (let dir = cwd; ; dir = dirname(dir)) {
		dirs.push(dir);
		if (existsSync(join(dir, ".git"))) return dirs;
		if (dirname(dir) === dir) return [cwd];
	}
}

/**
 * The package manager of the project in `cwd`: the `packageManager` of its
 * package.json or its lockfile, in `cwd`, then up to the root of the
 * repository when it is in one (a workspace keeps them there), else the one that ran `afora`
 * (`npm_config_user_agent`), else the one of the runtime.
 */
export function projectPackageManager(
	cwd: string,
	userAgent: string | undefined,
): PackageManager {
	for (const dir of projectDirs(cwd)) {
		const found =
			named(manifestOf(dir).packageManager, "@") ??
			LOCKFILES.find(([file]) => existsSync(join(dir, file)))?.[1];
		if (found) return found;
	}
	return (
		named(userAgent, "/") ??
		(process.versions.bun === undefined ? "npm" : "bun")
	);
}

/** What `afora init` needs in a project: the peers of afora, then its tools. */
const RUNTIME = ["@afora/core", "typebox"];
const TOOLS = ["@afora/cli", "@afora/mcp"];

/** A command of a package manager, run in the project. */
export interface InstallCommand {
	readonly command: PackageManager;
	readonly args: readonly string[];
}

/** Whether the Yarn of `cwd` is the first one, whose flags are not those of Yarn 2 and later. */
function isYarnOne(cwd: string, userAgent: string | undefined): boolean {
	for (const dir of projectDirs(cwd)) {
		const { packageManager } = manifestOf(dir);
		if (named(packageManager, "@") === "yarn") {
			return String(packageManager).startsWith("yarn@1.");
		}
		if (existsSync(join(dir, ".yarnrc.yml"))) return false;
		const lock = join(dir, "yarn.lock");
		if (existsSync(lock)) {
			return readFileSync(lock, "utf8").includes("# yarn lockfile v1");
		}
	}
	return userAgent?.startsWith("yarn/1.") === true;
}

/**
 * The flag that adds to the root of a workspace when `cwd` is one: without
 * it, pnpm and Yarn 1 refuse. Elsewhere pnpm refuses the flag itself, as
 * Yarn 2 and later do everywhere.
 */
function rootFlag(
	cwd: string,
	command: PackageManager,
	userAgent: string | undefined,
): readonly string[] {
	if (command === "pnpm") {
		return existsSync(join(cwd, "pnpm-workspace.yaml")) ? ["-w"] : [];
	}
	return command === "yarn" &&
		manifestOf(cwd).workspaces !== undefined &&
		isYarnOne(cwd, userAgent)
		? ["-W"]
		: [];
}

/**
 * The commands that add what the package.json of `cwd` does not list, each
 * package as `specOf` names it with its version; none when it lists them all.
 * `typescript` adds it too, for a project that init has just started.
 */
export function installCommands(
	cwd: string,
	command: PackageManager,
	specOf: (name: string) => string,
	options: {
		readonly userAgent?: string | undefined;
		readonly typescript?: boolean;
	} = {},
): InstallCommand[] {
	const manifest = manifestOf(cwd);
	const listed = new Set(
		[
			"dependencies",
			"devDependencies",
			"peerDependencies",
			"optionalDependencies",
		].flatMap((key) => Object.keys(manifest[key] ?? {})),
	);
	const add = command === "npm" ? "install" : "add";
	const dev = command === "bun" ? "-d" : "-D";
	const root = rootFlag(cwd, command, options.userAgent);
	const tools = options.typescript ? [...TOOLS, "typescript"] : TOOLS;
	return [
		{ names: RUNTIME, flags: root },
		{ names: tools, flags: [...root, dev] },
	].flatMap(({ names, flags }) => {
		const missing = names.filter((name) => !listed.has(name)).map(specOf);
		return missing.length === 0
			? []
			: [{ command, args: [add, ...flags, ...missing] }];
	});
}

/** The command as a person types it. */
export const lineOf = ({ command, args }: InstallCommand): string =>
	[command, ...args].join(" ");

/** Runs a package manager; a test gives its own. Gives the exit code and, when quiet, the output. */
export type Spawn = (
	command: PackageManager,
	args: readonly string[],
	options: { readonly cwd: string; readonly quiet: boolean },
) => Promise<{ readonly code: number; readonly output: string }>;

/**
 * How a package manager is spawned. On Windows `cmd.exe` looks for a command
 * in the current directory before the `PATH`; the variable stops it, so that
 * a file of the project is not taken for the package manager.
 */
export function spawnOptions(
	{ cwd, quiet }: { readonly cwd: string; readonly quiet: boolean },
	platform: string = process.platform,
) {
	const windows = platform === "win32";
	return {
		cwd,
		stdio: quiet
			? (["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"])
			: ("inherit" as const),
		shell: windows,
		env: windows
			? { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" }
			: process.env,
	};
}

/**
 * Runs `command args` in `cwd`, without a shell except on Windows (where
 * `npm` is `npm.cmd`; every word is one of this module, never text of the
 * caller). Quiet keeps the output to give it on a failure; otherwise it goes
 * to the terminal.
 */
export const spawnPackageManager: Spawn = (command, args, options) =>
	new Promise((done) => {
		const child = spawn(command, [...args], spawnOptions(options));
		let output = "";
		const keep = (chunk: unknown) => {
			output += String(chunk);
		};
		child.stdout?.on("data", keep);
		child.stderr?.on("data", keep);
		child.on("error", (error) => done({ code: 1, output: error.message }));
		child.on("close", (code) => done({ code: code ?? 1, output }));
	});
