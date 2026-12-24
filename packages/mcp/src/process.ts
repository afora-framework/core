import { spawn } from "node:child_process";

export interface RunResult {
	readonly code: number | null;
	readonly output: string;
	/** The command could not be started. */
	readonly missing: boolean;
	readonly timedOut: boolean;
}

/** Runs a command, collecting stdout and stderr; never rejects. */
export function run(
	command: string,
	args: readonly string[],
	options: {
		cwd: string;
		timeoutMs: number;
		/** The whole environment of the command; that of the server by default. */
		env?: Readonly<Record<string, string>>;
	},
): Promise<RunResult> {
	return new Promise((resolve) => {
		let output = "";
		let timedOut = false;
		const child = spawn(command, [...args], {
			cwd: options.cwd,
			...(options.env ? { env: options.env as NodeJS.ProcessEnv } : {}),
			stdio: ["ignore", "pipe", "pipe"],
		});
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
			// A process it started may hold the pipes open: "close" would wait for it.
			child.stdout.destroy();
			child.stderr.destroy();
			resolve({ code: null, output, missing: false, timedOut });
		}, options.timeoutMs);
		child.stdout.on("data", (chunk) => {
			output += chunk;
		});
		child.stderr.on("data", (chunk) => {
			output += chunk;
		});
		child.on("error", () => {
			clearTimeout(timer);
			resolve({ code: null, output, missing: true, timedOut });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code, output, missing: false, timedOut });
		});
	});
}
