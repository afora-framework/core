import { spawn } from "node:child_process";

/** The package managers `--install` runs. */
export const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/**
 * The package manager that ran create-afora, from `npm_config_user_agent`
 * (`bun/1.4.4 npm/? node/v24.3.0 darwin arm64`, `npm/11.4.2 node/v22.17.0
 * linux x64 workspaces/false`): its first word before `/`, when it is one of
 * `PACKAGE_MANAGERS`; `undefined` otherwise.
 */
export function packageManagerOf(
	userAgent: string | undefined,
): PackageManager | undefined {
	if (!userAgent) return undefined;
	const slash = userAgent.indexOf("/");
	if (slash <= 0) return undefined;
	const name = userAgent.slice(0, slash);
	return (PACKAGE_MANAGERS as readonly string[]).includes(name)
		? (name as PackageManager)
		: undefined;
}

/** What `--install` runs, the output aside: the exit code. */
export type Spawn = (
	command: PackageManager,
	args: readonly string[],
	options: { readonly cwd: string; readonly quiet: boolean },
) => Promise<{ readonly code: number; readonly output: string }>;

/**
 * Runs `command args` in `cwd`, without a shell except on Windows (where
 * `npm` is `npm.cmd`; the command is one of `PACKAGE_MANAGERS`, never text
 * of the caller). Quiet keeps its output to give it on a failure; otherwise
 * it goes to the terminal.
 */
export const spawnPackageManager: Spawn = (command, args, { cwd, quiet }) =>
	new Promise((resolve) => {
		const child = spawn(command, [...args], {
			cwd,
			stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
			shell: process.platform === "win32",
		});
		let output = "";
		child.stdout?.on("data", (chunk) => {
			output += String(chunk);
		});
		child.stderr?.on("data", (chunk) => {
			output += String(chunk);
		});
		child.on("error", (error) => resolve({ code: 1, output: error.message }));
		child.on("close", (code) => resolve({ code: code ?? 1, output }));
	});
