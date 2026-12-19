import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The package managers `afora init` installs with. */
const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/** The lockfile of each package manager. */
const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["pnpm-lock.yaml", "pnpm"],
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
 * The package manager of the project in `cwd`: the `packageManager` of its
 * package.json or its lockfile, looked for up to the root of the repository
 * (a workspace keeps them there), else the one that ran `afora`
 * (`npm_config_user_agent`), else the one of the runtime.
 */
export function projectPackageManager(
	cwd: string,
	userAgent: string | undefined,
): PackageManager {
	for (let dir = cwd; ; dir = dirname(dir)) {
		const found =
			named(manifestOf(dir).packageManager, "@") ??
			LOCKFILES.find(([file]) => existsSync(join(dir, file)))?.[1];
		if (found) return found;
		if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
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

/**
 * The commands that add what the package.json of `cwd` does not list, each
 * package as `specOf` names it with its version; none when it lists them all.
 */
export function installCommands(
	cwd: string,
	command: PackageManager,
	specOf: (name: string) => string,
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
	return [
		{ names: RUNTIME, flags: [] },
		{ names: TOOLS, flags: [dev] },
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
 * Runs `command args` in `cwd`, without a shell except on Windows (where
 * `npm` is `npm.cmd`; every word is one of this module, never text of the
 * caller). Quiet keeps the output to give it on a failure; otherwise it goes
 * to the terminal.
 */
export const spawnPackageManager: Spawn = (command, args, { cwd, quiet }) =>
	new Promise((done) => {
		const child = spawn(command, [...args], {
			cwd,
			stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
			shell: process.platform === "win32",
		});
		let output = "";
		const keep = (chunk: unknown) => {
			output += String(chunk);
		};
		child.stdout?.on("data", keep);
		child.stderr?.on("data", keep);
		child.on("error", (error) => done({ code: 1, output: error.message }));
		child.on("close", (code) => done({ code: code ?? 1, output }));
	});
