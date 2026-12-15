/**
 * How a process that runs code written by a model is started: a baseline's
 * app.ts (the `smoke` and `check` tools, eval/check.ts) or what an afora run
 * generated (eval/check.ts). Such a process never gets a credential:
 *
 * - its environment is an allow-list (PATH, HOME, TMPDIR, the locale), plus
 *   what the caller adds (JWT_SECRET, DATABASE_PATH), never a copy of ours;
 * - with AFORA_EVAL_SANDBOX_USER set (the workflow sets it), it runs as that
 *   user through `sudo -n -u <user> -- env -i ...`: another user cannot read
 *   the memory or the /proc/<pid>/environ of ours, nor files only we can
 *   read, and the workflow kills whatever it left running once the step ends.
 *
 * The API key itself is read once, by clientOrExit, and taken out of
 * process.env before any process is started (scripts/claude.ts).
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";

/** The variables a process running model-written code keeps from ours. */
export const ALLOWED_ENV = [
	"PATH",
	"HOME",
	"TMPDIR",
	"TMP",
	"TEMP",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"TZ",
	"TERM",
	"NO_COLOR",
	"FORCE_COLOR",
] as const;

/** The environment of a process running model-written code: the allow-list, then `extra`. */
export function childEnv(
	extra: Readonly<Record<string, string | undefined>> = {},
	env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const key of ALLOWED_ENV) {
		const value = env[key];
		if (value !== undefined) out[key] = value;
	}
	for (const [key, value] of Object.entries(extra)) {
		if (value === undefined) delete out[key];
		else out[key] = value;
	}
	return out;
}

/** The user model-written code runs as, when the evaluation runs on a shared machine. */
export const sandboxUser = (
	env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined => env.AFORA_EVAL_SANDBOX_USER || undefined;

/** `command` with its program resolved: `sudo` resets PATH before `env` runs it. */
function resolved(command: readonly string[]): string[] {
	const [program, ...args] = command as [string, ...string[]];
	if (program === "bun") return [process.execPath, ...args];
	return [Bun.which(program) ?? program, ...args];
}

/**
 * The command and environment to spawn `command` with, so that what it runs
 * gets `childEnv(extra)` and nothing else; as `user` when one is given.
 */
export function sandboxed(
	command: readonly string[],
	extra: Readonly<Record<string, string | undefined>> = {},
	{
		user = sandboxUser(),
		env = process.env,
	}: {
		user?: string;
		env?: Readonly<Record<string, string | undefined>>;
	} = {},
): { command: string[]; env: Record<string, string> } {
	const childVars = childEnv(extra, env);
	if (!user) return { command: [...command], env: childVars };
	if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) {
		throw new Error(`AFORA_EVAL_SANDBOX_USER: "${user}" is not a user name.`);
	}
	// the user's own home and temporary directory, not ours
	const vars = { ...childVars, HOME: `/home/${user}`, TMPDIR: "/tmp" };
	const program = resolved(command);
	if (basename(program[0] as string) === "sudo") {
		throw new Error("A sandboxed command cannot be sudo.");
	}
	return {
		command: [
			"sudo",
			"-n",
			"-u",
			user,
			"--",
			"/usr/bin/env",
			"-i",
			...Object.entries(vars).map(([key, value]) => `${key}=${value}`),
			...program,
		],
		env: childEnv({}, env),
	};
}

/** The processes under `pid` (Linux, from /proc), deepest last; none elsewhere. */
function descendants(pid: number): string[] {
	const children = new Map<string, string[]>();
	let entries: string[];
	try {
		entries = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
	} catch {
		return [];
	}
	for (const entry of entries) {
		try {
			// the parent is the 2nd field after the name, which is in parentheses
			const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
			const parent = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
			if (parent)
				children.set(parent, [...(children.get(parent) ?? []), entry]);
		} catch {}
	}
	const found: string[] = [];
	const queue = [String(pid)];
	while (queue.length > 0) {
		for (const next of children.get(queue.shift() as string) ?? []) {
			found.push(next);
			queue.push(next);
		}
	}
	return found;
}

/**
 * Kills a process started from `sandboxed`, and, as the sandbox user, what
 * it runs: `sudo` is ours but what it runs is not, so that user kills it.
 */
export function kill(
	child: Pick<Bun.Subprocess, "pid" | "kill">,
	{
		signal = "SIGKILL",
		user = sandboxUser(),
	}: { signal?: NodeJS.Signals; user?: string } = {},
): void {
	const below = user ? descendants(child.pid) : [];
	if (user && below.length > 0) {
		Bun.spawnSync(
			["sudo", "-n", "-u", user, "--", "/bin/kill", "-KILL", ...below],
			{ env: childEnv(), stdout: "ignore", stderr: "ignore" },
		);
	}
	child.kill(signal);
}

/** What a process gave: its code, its output, and whether it was stopped for taking too long. */
export interface Collected {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
}

/**
 * Waits for a process started from `sandboxed`, killing it past `timeoutMs`.
 * Once killed, what it printed is waited for 2 seconds at most: a process it
 * left behind (or, as the sandbox user, the app under a killed `sudo`) can
 * hold its output open, and must not hold the evaluation with it.
 */
export async function collect(
	child: Bun.Subprocess<"ignore" | "pipe" | Blob, "pipe", "pipe">,
	timeoutMs: number,
	{
		signal = "SIGKILL",
		user = sandboxUser(),
	}: { signal?: NodeJS.Signals; user?: string } = {},
): Promise<Collected> {
	let timedOut = false;
	let giveUp: () => void = () => {};
	const gaveUp = new Promise<undefined>((resolve) => {
		giveUp = () => resolve(undefined);
	});
	let grace: Timer | undefined;
	const timer = setTimeout(() => {
		timedOut = true;
		kill(child, { signal, user });
		grace = setTimeout(giveUp, 2_000);
	}, timeoutMs);
	const done = Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	const result = await Promise.race([done, gaveUp]);
	clearTimeout(timer);
	clearTimeout(grace);
	if (!result) return { code: null, stdout: "", stderr: "", timedOut };
	const [stdout, stderr, code] = result;
	return { code, stdout, stderr, timedOut };
}
