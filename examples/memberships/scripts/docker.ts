// What the scripts that run containers share.
import { join } from "node:path";

export const COMPOSE = join(import.meta.dir, "../compose.yaml");

export type Env = Readonly<Record<string, string | undefined>>;

/** Runs `cmd`; its exit code, standard output, and both streams together. */
export function sh(
	cmd: readonly string[],
	{ cwd, env = {} }: { cwd?: string; env?: Env } = {},
) {
	const result = Bun.spawnSync([...cmd], {
		cwd,
		env: { ...process.env, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdout = result.stdout.toString();
	return {
		code: result.exitCode ?? 1,
		stdout,
		output: `${stdout}${result.stderr.toString()}`,
	};
}

export function must(
	cmd: readonly string[],
	options?: { env?: Env; cwd?: string },
) {
	const result = sh(cmd, options);
	if (result.code !== 0) {
		throw new Error(`${cmd.join(" ")} failed:\n${result.output}`);
	}
	return result.stdout.trim();
}

/** `docker compose` of the example, in the project `name`. */
export const composeOf = (name: string) => [
	"docker",
	"compose",
	"--project-name",
	name,
	"--file",
	COMPOSE,
];

/** The address of the API of the running container of `name`. */
export function addressOf(name: string, env: Env) {
	const published = must([...composeOf(name), "port", "app", "3000"], { env });
	return `http://${published.split("\n")[0]}`;
}

/** Whether `url` answers 200 before `ms` are over. */
export async function answers(url: () => string, ms: number) {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		try {
			const response = await fetch(url(), {
				signal: AbortSignal.timeout(2000),
			});
			if (response.status === 200) return true;
		} catch {
			// Not listening yet.
		}
		await Bun.sleep(200);
	}
	return false;
}
