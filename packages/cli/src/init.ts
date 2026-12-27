import {
	installCommands,
	lineOf,
	projectPackageManager,
	type Spawn,
} from "./install";
import { chooseAgent } from "./interface";
import { print, type Session } from "./ui/session";

/** What `afora init` knows of `@afora/codegen`, which writes the files. */
interface Agents {
	readonly AGENTS?: readonly string[];
	readonly detectAgents?: (root: string) => Promise<readonly string[]>;
}

/** Takes `--no-install`, which is of `afora` alone, out of `forward`; gives whether to install. */
export function takeInstall(forward: string[]): boolean {
	const kept = forward.filter((arg) => arg !== "--no-install");
	const install = kept.length === forward.length;
	forward.splice(0, forward.length, ...kept);
	return install;
}

/**
 * Asks for the agent in a terminal, when the files of the project do not
 * tell it: among all of them when none is found, among those found (or all
 * of those) when there are several. Adds the answer to `forward`; `false`
 * when cancelled.
 */
export async function askAgent(
	s: Session,
	forward: string[],
	cli: Agents,
): Promise<boolean> {
	if (forward.includes("--agent") || cli.AGENTS === undefined) return true;
	const found = (await cli.detectAgents?.(s.io.cwd)) ?? [];
	if (found.length === 1) return true;
	const chosen =
		found.length === 0
			? await chooseAgent(s, cli.AGENTS)
			: await chooseAgent(s, found, ALL);
	if (chosen === undefined) {
		print(s, [`  ${s.errPaint.role("muted", s.m.cancelled)}`, ""], "err");
		return false;
	}
	// Without --agent, the package sets up every client it finds.
	if (chosen !== ALL) forward.push("--agent", chosen);
	return true;
}

/** The choice that sets up every client found. */
const ALL = "all";

/** What the install of `afora init` came to, as `--json` tells it. */
export interface InstallReport {
	/** The commands, in the order they run. */
	readonly commands: readonly string[];
	readonly status: "installed" | "dry-run" | "failed" | "up-to-date";
	/** Why it failed, and what to run by hand. */
	readonly error?: string;
}

/**
 * Installs what the project lacks, after the files are written: the
 * package.json is there by then, so a package manager does not look for one
 * above the project. `tell` takes each line for a person; with `quiet`, what
 * the package manager prints is kept for the error.
 */
export async function installFor(
	s: Session,
	options: {
		readonly dryRun: boolean;
		readonly quiet: boolean;
		/** Whether init started the project, now or in an earlier run, with a tsconfig.json: TypeScript goes with it. */
		readonly started: boolean;
		readonly specOf: (name: string) => string;
		readonly spawn: Spawn;
		readonly tell: (line: string) => void;
	},
): Promise<InstallReport> {
	const { cwd, env } = s.io;
	const userAgent = env?.npm_config_user_agent;
	const manager = projectPackageManager(cwd, userAgent);
	const todo = installCommands(cwd, manager, options.specOf, {
		userAgent,
		typescript: options.started,
	});
	const commands = todo.map(lineOf);
	if (todo.length === 0) return { commands, status: "up-to-date" };
	if (options.dryRun) {
		for (const line of commands) options.tell(`would run ${line}`);
		return { commands, status: "dry-run" };
	}
	for (const [i, { command, args }] of todo.entries()) {
		options.tell(`running ${commands[i]}`);
		const result = await options.spawn(command, args, {
			cwd,
			quiet: options.quiet,
		});
		if (result.code !== 0) {
			const output = result.output.trimEnd();
			return {
				commands,
				status: "failed",
				error: `${command} exited with ${result.code}${output ? `:\n${output}` : "."}\nThe files are written. Install by hand:\n${commands
					.slice(i)
					.map((line) => `  ${line}`)
					.join("\n")}`,
			};
		}
	}
	return { commands, status: "installed" };
}
