/**
 * Runs the tests of the packages of ecosystem.json against the packages built
 * from this checkout, for .github/workflows/ecosystem.yml:
 *
 *   bun scripts/ecosystem.ts matrix                 # validates the list, prints the names
 *   bun scripts/ecosystem.ts pack <out>             # the tarballs of the built packages
 *   bun scripts/ecosystem.ts run <name> --packages <dir> --out <file>
 *   bun scripts/ecosystem.ts selftest               # the runner against tests/ecosystem/fixture
 *
 * The code of a listed package is not ours. On the host run only `git`, to get
 * the pinned ref, and `docker`: everything that reads or runs the package is in
 * a container with no variable of this environment, the checkout read-only and,
 * for the test, no network. The exit code is all that is read from it.
 *
 * Exit code 1: a regression (the tests pass with the published core and fail
 * with this one), a list that does not validate, a tarball that does not build,
 * or a runner that could not check (docker, the image, the registry).
 */
import {
	appendFileSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type EcosystemEntry, readEcosystem } from "./ecosystem-list.ts";
import { parseVersion } from "./release-channel.ts";

/** As the images of ci.yml, pinned by digest. */
export const IMAGE =
	"oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d";
/** Each phase has its own limit, under the 20 minutes of the job. */
const PHASE_MS = 8 * 60_000;
/** The exit of ecosystem-container.ts for an `@afora/*` with no tarball. */
const NO_TARBALL = 3;

export interface ExecOptions {
	readonly env: Record<string, string>;
	readonly timeoutMs: number;
	/** Run when the limit is reached: killing the docker CLI leaves the container. */
	readonly onTimeout?: readonly string[];
	/** Returns what the command prints, in place of writing it. */
	readonly capture?: boolean;
}

export interface Deps {
	readonly exec: (
		argv: string[],
		options: ExecOptions,
	) => Promise<{ code: number; timedOut: boolean; stdout?: string }>;
	readonly write: (text: string) => void;
	/** npm's `latest` of @afora/core. */
	readonly latest: () => Promise<string>;
}

export type Outcome =
	| "pass"
	| "regression"
	| "control-failed"
	/** It needs an `@afora/*` package that is not built here. */
	| "untestable";

/** What result.json holds, and nothing else. */
export interface Result {
	readonly name: string;
	readonly outcome: Outcome;
	readonly control: string;
	readonly core: string;
	readonly sha: string;
}

export interface Run {
	readonly result: Result;
	/** A test failed and passed when run again. */
	readonly flaky: boolean;
}

export type RunnableEntry = Pick<
	EcosystemEntry,
	"name" | "test" | "directory" | "uses" | "control"
> &
	(
		| { readonly repository: string; readonly ref: string }
		/** A local folder: the fixture of selftest. */
		| { readonly path: string }
	);

/** The check could not be done: never a verdict on the package. */
export class RunnerError extends Error {}

export const exitCodeOf = (outcome: Outcome) =>
	outcome === "regression" ? 1 : 0;

const pick = (...names: string[]) =>
	Object.fromEntries(
		names.flatMap((name) => {
			const value = process.env[name];
			return value === undefined ? [] : [[name, value]];
		}),
	);

/** What the docker CLI of the host reads. None of it enters a container. */
const dockerEnv = () =>
	pick("PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT");

const gitEnv = () => ({
	...pick("PATH", "HOME"),
	// a filter or a hook configured on the runner must not act on a fetched tree
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_SYSTEM: "/dev/null",
	GIT_TERMINAL_PROMPT: "0",
});

/**
 * Runs `run` with the workflow commands of GitHub Actions turned off, under a
 * token its output cannot know.
 */
async function quoted<T>(deps: Deps, run: () => Promise<T>): Promise<T> {
	const token = crypto.randomUUID();
	deps.write(`::stop-commands::${token}\n`);
	try {
		return await run();
	} finally {
		deps.write(`\n::${token}::\n`);
	}
}

interface Container {
	readonly mounts: readonly (readonly [string, string, "ro" | "rw"])[];
	readonly network: boolean;
	readonly command: readonly string[];
}

/**
 * One command in one new container. `create`, `start` and `wait` fail only when
 * docker does, and `wait` prints what the command exited with: a test that
 * exits 125, which `docker run` also uses for itself, is a failed test.
 */
async function container(deps: Deps, options: Container) {
	const name = `afora-ecosystem-${crypto.randomUUID()}`;
	const create = [
		"docker",
		"create",
		"--name",
		name,
		...(options.network ? [] : ["--network", "none"]),
		"--cap-drop",
		"ALL",
		"--security-opt",
		"no-new-privileges",
		"--pids-limit",
		"512",
		"--memory",
		"4g",
		"--user",
		`${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
		"-e",
		"HOME=/tmp",
		...options.mounts.flatMap(([source, target, mode]) => [
			"--mount",
			`type=bind,source=${source},target=${target}${mode === "ro" ? ",readonly" : ""}`,
		]),
		"--workdir",
		"/work",
		IMAGE,
		...options.command,
	];
	const limit = {
		env: dockerEnv(),
		timeoutMs: PHASE_MS,
		onTimeout: ["docker", "kill", name],
	};
	const docker = async (argv: string[], more?: Partial<ExecOptions>) => {
		const done = await deps.exec(argv, { ...limit, ...more });
		if (done.code !== 0 && !done.timedOut)
			throw new RunnerError(`docker ${argv[1]} failed (exit ${done.code})`);
		return done;
	};
	return quoted(deps, async () => {
		try {
			await docker(create);
			await docker(["docker", "start", name]);
			// its exit is not the container's: it ends when the output does
			const logs = await deps.exec(["docker", "logs", "-f", name], limit);
			const hung = { passed: false, timedOut: true, code: undefined };
			if (logs.timedOut) return hung;
			const ended = await docker(["docker", "wait", name], { capture: true });
			if (ended.timedOut) return hung;
			const code = Number(ended.stdout?.trim());
			return { passed: code === 0, timedOut: false, code };
		} finally {
			await deps.exec(["docker", "rm", "-f", name], {
				env: dockerEnv(),
				timeoutMs: PHASE_MS,
			});
		}
	});
}

async function ensureImage(deps: Deps) {
	const host = (argv: string[]) =>
		deps.exec(argv, { env: dockerEnv(), timeoutMs: PHASE_MS });
	const found = await host(["docker", "image", "inspect", "-f", "ok", IMAGE]);
	if (found.code === 0) return;
	for (let attempt = 0; attempt < 2; attempt++)
		if ((await host(["docker", "pull", "-q", IMAGE])).code === 0) return;
	throw new RunnerError(`could not pull ${IMAGE}`);
}

/** The pinned ref in a new folder, or false. No submodules, no LFS. */
async function checkout(
	deps: Deps,
	target: string,
	repository: string,
	ref: string,
) {
	const steps = [
		["git", "init", "-q", target],
		[
			"git",
			"-C",
			target,
			"fetch",
			"-q",
			"--depth",
			"1",
			"--no-tags",
			"--no-recurse-submodules",
			"--",
			repository,
			ref,
		],
		["git", "-C", target, "checkout", "-q", "FETCH_HEAD"],
	];
	for (const argv of steps) {
		const done = await quoted(deps, () =>
			deps.exec(argv, { env: gitEnv(), timeoutMs: PHASE_MS }),
		);
		if (done.code !== 0) return false;
	}
	return true;
}

export interface RunInput {
	readonly entry: RunnableEntry;
	/** The folder `pack` wrote. */
	readonly packages: string;
	/** The version and the commit the tarballs were built from. */
	readonly core: string;
	readonly sha: string;
	readonly deps: Deps;
}

export async function runEntry(input: RunInput): Promise<Run> {
	const { entry, deps } = input;
	await ensureImage(deps);
	const control = entry.control ?? (await deps.latest());
	const base = realpathSync(mkdtempSync(join(tmpdir(), "afora-ecosystem-")));
	const script = join(import.meta.dir, "ecosystem-container.ts");
	let folders = 0;
	const folder = () => {
		const path = join(base, String(folders++));
		mkdirSync(path);
		return path;
	};
	let flaky = false;
	const done = (outcome: Outcome): Run => ({
		result: {
			name: entry.name,
			outcome,
			control,
			core: input.core,
			sha: input.sha,
		},
		flaky,
	});

	/** Its own work folder and containers: one side cannot touch the other's. */
	const passes = async (
		source: string,
		side: "control" | "new",
	): Promise<"passed" | "failed" | "untestable"> => {
		const config = JSON.stringify({
			directory: entry.directory ?? ".",
			uses: entry.uses ?? [],
			...(side === "control" ? { version: control } : {}),
		});
		let work = "";
		// an install is tried twice: a registry can fail once
		for (let attempt = 0; ; attempt++) {
			work = folder();
			const prepared = await container(deps, {
				network: true,
				mounts: [
					[source, "/src", "ro"],
					[script, "/runner/prepare.ts", "ro"],
					...(side === "new"
						? ([[input.packages, "/packages", "ro"]] as const)
						: []),
					[work, "/work", "rw"],
				],
				command: ["bun", "/runner/prepare.ts", config],
			});
			if (prepared.passed) break;
			if (side === "new" && prepared.code === NO_TARBALL) return "untestable";
			if (prepared.timedOut || attempt === 1) return "failed";
		}
		const test = () =>
			container(deps, {
				network: false,
				mounts: [[work, "/work", "rw"]],
				// one argument of the container's shell: the host has none
				command: [
					"sh",
					"-c",
					'cd /work/package && exec sh -c "$0"',
					entry.test,
				],
			});
		const first = await test();
		// a hang is not run again: two would take the whole job
		if (first.passed) return "passed";
		if (first.timedOut) return "failed";
		const second = await test();
		flaky ||= second.passed;
		return second.passed ? "passed" : "failed";
	};

	try {
		let source = "";
		if ("path" in entry) source = realpathSync(entry.path);
		else
			for (let attempt = 0; source === ""; attempt++) {
				const target = folder();
				if (await checkout(deps, target, entry.repository, entry.ref))
					source = target;
				else if (attempt === 1) return done("control-failed");
			}
		if ((await passes(source, "control")) !== "passed")
			return done("control-failed");
		const next = await passes(source, "new");
		if (next === "untestable") return done(next);
		return done(next === "passed" ? "pass" : "regression");
	} finally {
		try {
			rmSync(base, { recursive: true, force: true });
		} catch {
			// a package can leave a folder that cannot be removed
		}
	}
}

const spawnExec: Deps["exec"] = async (argv, options) => {
	const child = Bun.spawn(argv, {
		env: options.env,
		stdin: "ignore",
		stdout: options.capture ? "pipe" : "inherit",
		// one stream: the runner reads two in no order, and the line that turns
		// the commands off has to come first
		stderr: 1,
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		if (options.onTimeout)
			Bun.spawnSync([...options.onTimeout], { env: options.env });
		child.kill("SIGKILL");
	}, options.timeoutMs);
	const stdout = options.capture
		? await new Response(child.stdout as ReadableStream).text()
		: undefined;
	const code = await child.exited;
	clearTimeout(timer);
	return { code, timedOut, stdout };
};

async function npmLatest(): Promise<string> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = await fetch(
			"https://registry.npmjs.org/-/package/@afora/core/dist-tags",
		).catch(() => undefined);
		if (!response?.ok) continue;
		const { latest } = (await response.json()) as { latest?: string };
		if (latest && parseVersion(latest)) return latest;
	}
	throw new RunnerError("could not read the latest @afora/core from npm");
}

const hostDeps: Deps = {
	exec: spawnExec,
	write: (text) => void process.stdout.write(text),
	latest: npmLatest,
};

const root = join(import.meta.dir, "..");

function output(command: string[], cwd = root): string {
	const done = Bun.spawnSync(command, { cwd, stderr: "inherit" });
	if (done.exitCode !== 0) throw new Error(`${command.join(" ")} failed`);
	return done.stdout.toString().trim();
}

/** Packs the built packages of `dirs` and writes tarballs.json. */
function pack(out: string, dirs: readonly string[]) {
	mkdirSync(out, { recursive: true });
	const tarballs: Record<string, { file: string; version: string }> = {};
	for (const dir of dirs) {
		const manifest = JSON.parse(
			readFileSync(join(root, dir, "package.json"), "utf8"),
		);
		if (manifest.private) continue;
		const { name, version } = manifest;
		const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
		output(
			[
				"bun",
				"pm",
				"pack",
				"--quiet",
				"--ignore-scripts",
				"--destination",
				resolve(out),
			],
			join(root, dir),
		);
		if (!existsSync(join(out, file)))
			throw new Error(`bun pm pack of ${name} did not write ${file}`);
		tarballs[name] = { file, version };
	}
	writeFileSync(join(out, "tarballs.json"), JSON.stringify(tarballs));
}

/** The root and every package under `from`. */
export const packageDirs = (from = root) => [
	".",
	...readdirSync(join(from, "packages"))
		.filter((name) => existsSync(join(from, "packages", name, "package.json")))
		.sort()
		.map((name) => `packages/${name}`),
];

function summarize({ result, flaky }: Run) {
	const file = process.env.GITHUB_STEP_SUMMARY;
	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const url = GITHUB_RUN_ID
		? `[run](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID})`
		: "local";
	const row = `| \`${result.name}\` | ${result.core} (${result.sha.slice(0, 7)}) | ${result.control} | ${result.outcome}${flaky ? " (flaky)" : ""} | ${url} |`;
	if (file)
		appendFileSync(
			file,
			`| Package | Core | Control | Result | Run |\n|---|---|---|---|---|\n${row}\n`,
		);
	if (result.outcome === "control-failed")
		console.log(
			`::warning::${result.name}: the control run with ${result.control} failed, so the new core was not checked`,
		);
	if (result.outcome === "untestable")
		console.log(
			`::warning::${result.name}: cannot be tested here, it needs an @afora package that is not built from this ref`,
		);
	console.log(row);
}

const OWN_ENTRY = "afora-blog";

/**
 * The listed package of this repository's own, which selftest runs. By name: a
 * package of someone else must not decide whether the runner works.
 */
export function ownEntry<E extends { name: string }>(entries: readonly E[]): E {
	const own = entries.find(({ name }) => name === OWN_ENTRY);
	if (!own) throw new Error(`ecosystem.json: ${OWN_ENTRY} is not listed`);
	return own;
}

/**
 * The runner on a package of this repository's own, with no list and no job:
 * a good core passes, a broken one is a regression, a failing control does not
 * block, and the listed blog passes.
 */
async function selftest(): Promise<number> {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "afora-selftest-")));
	const good = join(base, "good");
	const broken = join(base, "broken");
	// what the fixture and the listed entry install; rag types codegen
	const dirs = ["rag", "codegen", "hono", "drizzle"].map(
		(name) => `packages/${name}`,
	);
	try {
		output(["bun", "run", "build"]);
		for (const dir of dirs) output(["bun", "run", "--cwd", dir, "build"]);
		pack(good, [".", ...dirs]);

		cpSync(good, broken, { recursive: true });
		const core = JSON.parse(readFileSync(join(good, "tarballs.json"), "utf8"))[
			"@afora/core"
		] as { file: string; version: string };
		const unpacked = join(base, "unpacked");
		mkdirSync(unpacked);
		output(["tar", "xzf", join(good, core.file), "-C", unpacked]);
		writeFileSync(
			join(unpacked, "package/dist/index.js"),
			'throw new Error("broken on purpose");\n',
		);
		output(["tar", "czf", join(broken, core.file), "-C", unpacked, "package"]);

		// the fixture's probe fails if one of these reaches a container
		process.env.GITHUB_TOKEN = "selftest-sentinel";
		process.env.ACTIONS_RUNTIME_TOKEN = "selftest-sentinel";

		const path = join(base, "fixture");
		mkdirSync(path);
		const from = join(root, "tests/ecosystem/fixture");
		for (const file of ["package.json", "fixture.test.ts"])
			copyFileSync(join(from, file), join(path, file));
		const fixture: RunnableEntry = {
			...JSON.parse(readFileSync(join(from, "entry.json"), "utf8")),
			path,
		};
		const blog = ownEntry(readEcosystem(join(root, "ecosystem.json")));

		const cases: [string, RunnableEntry, string, Outcome][] = [
			["the fixture on this core", fixture, good, "pass"],
			["the fixture on a broken core", fixture, broken, "regression"],
			[
				"a failing control",
				{ ...fixture, test: "false" },
				good,
				"control-failed",
			],
			[
				"a test that exits 125, as docker does for itself",
				{ ...fixture, test: "exit 125" },
				good,
				"control-failed",
			],
			[
				"a package of ours that is not built here",
				{ ...fixture, uses: ["@afora/core", "@afora/ws"] },
				good,
				"untestable",
			],
			[blog.name, blog, good, "pass"],
		];
		const lines: string[] = [];
		let failed = false;
		for (const [label, entry, packages, expected] of cases) {
			const { result } = await runEntry({
				entry,
				packages,
				core: core.version,
				sha: output(["git", "rev-parse", "HEAD"]),
				deps: hostDeps,
			});
			const ok = result.outcome === expected;
			failed ||= !ok;
			lines.push(
				`${ok ? "pass" : "FAIL"}  ${label}: ${result.outcome}, exit ${exitCodeOf(result.outcome)} (control ${result.control})`,
			);
		}
		console.log(lines.join("\n"));
		return failed ? 1 : 0;
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
}

async function main([command, ...args]: string[]): Promise<number> {
	const option = (name: string) => {
		const value = args[args.indexOf(name) + 1];
		if (!args.includes(name) || !value) throw new Error(`${name} is missing`);
		return value;
	};
	const list = () => readEcosystem(join(root, "ecosystem.json"));
	switch (command) {
		case "matrix":
			console.log(JSON.stringify(list().map(({ name }) => name)));
			return 0;
		case "pack":
			if (!args[0]) throw new Error("pack <out>");
			pack(args[0], packageDirs());
			return 0;
		case "run": {
			const entry = list().find(({ name }) => name === args[0]);
			if (!entry) throw new Error(`${args[0]} is not in ecosystem.json`);
			const run = await runEntry({
				entry,
				packages: realpathSync(option("--packages")),
				core: JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
					.version,
				sha: output(["git", "rev-parse", "HEAD"]),
				deps: hostDeps,
			});
			writeFileSync(option("--out"), JSON.stringify(run.result));
			summarize(run);
			return exitCodeOf(run.result.outcome);
		}
		case "selftest":
			return selftest();
		default:
			throw new Error("usage: ecosystem.ts matrix | pack | run | selftest");
	}
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
