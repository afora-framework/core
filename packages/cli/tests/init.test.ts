import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Io, run } from "../src";
import { askAgent } from "../src/init";
import {
	installCommands,
	projectPackageManager,
	type Spawn,
	spawnOptions,
} from "../src/install";
import { sessionOf } from "../src/ui/session";
import { ownManifest } from "../src/version";

const VERSION = ownManifest().version;
const dirs: string[] = [];
async function temp(files: Record<string, string> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-cli-init-"));
	dirs.push(dir);
	for (const [path, text] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), text);
	}
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

/** Runs `afora init` in `dir` with a fake package manager; gives what it was asked to run. */
async function init(
	dir: string,
	args: string[],
	result = { code: 0, output: "" },
) {
	const spawned: { line: string; cwd: string; files: string[] }[] = [];
	const spawn: Spawn = async (command, rest, { cwd }) => {
		spawned.push({
			line: [command, ...rest].join(" "),
			cwd,
			files: (await readdir(cwd)).sort(),
		});
		return result;
	};
	const stdout: string[] = [];
	const stderr: string[] = [];
	const io: Io = {
		out: (text) => void stdout.push(text),
		err: (text) => void stderr.push(text),
		env: { npm_config_user_agent: "bun/1.4.4 npm/? node/v24.3.0" },
		isTTY: false,
		cwd: dir,
	};
	const before = process.cwd();
	// What @afora/codegen prints in plain mode goes to the process.
	const log = console.log;
	const error = console.error;
	console.log = (text: string) => void stdout.push(`${text}\n`);
	console.error = (text: string) => void stderr.push(`${text}\n`);
	process.chdir(dir);
	try {
		const code = await run(["init", ...args], io, undefined, spawn);
		return { code, spawned, stdout: stdout.join(""), stderr: stderr.join("") };
	} finally {
		process.chdir(before);
		console.log = log;
		console.error = error;
	}
}

const CORE = `bun add @afora/core@${VERSION} typebox@^1`;
const TOOLS = `bun add -d @afora/cli@${VERSION} @afora/mcp@${VERSION} typescript`;

describe("afora init installs what the project lacks (#463)", () => {
	test("in an empty folder: the files first, then the packages, at the version of afora (#463)", async () => {
		const dir = await temp();
		const result = await init(dir, ["--agent", "codex"]);
		expect(result.code).toBe(0);
		expect(result.spawned.map(({ line }) => line)).toEqual([CORE, TOOLS]);
		// package.json is there before a package manager looks for one.
		expect(result.spawned[0]?.files).toEqual([
			".codex",
			"AGENTS.md",
			"package.json",
			"tsconfig.json",
		]);
		expect(result.stdout).toContain(`running ${CORE}`);
	});

	test("a project that lists them installs nothing (#463)", async () => {
		const dir = await temp({
			"package.json": JSON.stringify({
				dependencies: { "@afora/core": "*", typebox: "*" },
				devDependencies: { "@afora/cli": "*", "@afora/mcp": "*" },
			}),
		});
		const result = await init(dir, ["--agent", "claude"]);
		expect(result.code).toBe(0);
		expect(result.spawned).toEqual([]);
	});

	test("--no-install and --dry-run install nothing, and so does a refusal (#463)", async () => {
		const skipped = await init(await temp(), [
			"--agent",
			"claude",
			"--no-install",
		]);
		expect([skipped.code, skipped.spawned]).toEqual([0, []]);
		expect(skipped.stdout).not.toContain("bun add");

		const empty = await temp();
		const dry = await init(empty, ["--agent", "claude", "--dry-run"]);
		expect([dry.code, dry.spawned]).toEqual([0, []]);
		expect(dry.stdout).toContain(`would run ${CORE}\nwould run ${TOOLS}\n`);
		expect(await readdir(empty)).toEqual([]);

		const refused = await init(await temp({ ".mcp.json": "{ not json" }), [
			"--agent",
			"claude",
		]);
		expect([refused.code, refused.spawned]).toEqual([1, []]);
	});

	test("a failed install keeps the files, exits 1 and says what to run (#463)", async () => {
		const dir = await temp();
		const result = await init(dir, ["--agent", "agents"], {
			code: 7,
			output: "no network\n",
		});
		expect(result.code).toBe(1);
		expect(result.spawned).toHaveLength(1);
		expect(result.stderr).toBe(
			`bun exited with 7:\nno network\nThe files are written. Install by hand:\n  ${CORE}\n  ${TOOLS}\n`,
		);
		expect((await readdir(dir)).sort()).toEqual([
			"AGENTS.md",
			"package.json",
			"tsconfig.json",
		]);
	});

	test("a later run adds what a failed or skipped install left, typescript included (#463)", async () => {
		const failed = await temp();
		await init(failed, ["--agent", "agents"], { code: 7, output: "" });
		const skipped = await temp();
		await init(skipped, ["--agent", "agents", "--no-install"]);
		for (const dir of [failed, skipped]) {
			const again = await init(dir, ["--agent", "agents"]);
			expect(again.code).toBe(0);
			expect(again.spawned.map(({ line }) => line)).toEqual([CORE, TOOLS]);
		}
		// A JavaScript project is not given TypeScript, the first time or later.
		const js = await temp({ "index.js": "" });
		for (let i = 0; i < 2; i++) {
			const result = await init(js, ["--agent", "agents"]);
			expect(result.spawned.at(-1)?.line).not.toContain("typescript");
		}
	});

	test("on Windows, the shell does not look for the package manager in the project (#463)", () => {
		const name = "NoDefaultCurrentDirectoryInExePath";
		const before = process.env[name];
		delete process.env[name];
		const windows = spawnOptions({ cwd: "/p", quiet: true }, "win32");
		const linux = spawnOptions({ cwd: "/p", quiet: false }, "linux");
		if (before !== undefined) process.env[name] = before;
		expect(windows.shell).toBe(true);
		expect(windows.env.NoDefaultCurrentDirectoryInExePath).toBe("1");
		expect(windows.env.PATH).toBe(process.env.PATH);
		expect(linux.shell).toBe(false);
		expect(linux.env).toBe(process.env);
	});

	test("--json tells the install in its one document (#463)", async () => {
		const ok = await init(await temp(), ["--agent", "agents", "--json"]);
		expect(JSON.parse(ok.stdout)).toMatchObject({
			command: "init",
			ok: true,
			install: { status: "installed", commands: [CORE, TOOLS] },
		});
		const failed = await init(await temp(), ["--agent", "agents", "--json"], {
			code: 1,
			output: "x",
		});
		expect(failed.code).toBe(1);
		expect(JSON.parse(failed.stdout)).toMatchObject({
			ok: false,
			exitCode: 1,
			install: { status: "failed" },
		});
	});

	test("the package manager is the project's, then the one that ran afora (#463)", async () => {
		const npm = "npm/11.4.2 node/v22.17.0 linux x64 workspaces/false";
		const of = async (files: Record<string, string>, agent?: string) =>
			projectPackageManager(await temp({ ".git/HEAD": "", ...files }), agent);
		expect(await of({ "pnpm-lock.yaml": "" }, npm)).toBe("pnpm");
		// A pnpm workspace that was never installed has no lockfile yet.
		expect(await of({ "pnpm-workspace.yaml": "" }, npm)).toBe("pnpm");
		expect(await of({ "bun.lock": "" }, npm)).toBe("bun");
		expect(await of({ "yarn.lock": "" }, npm)).toBe("yarn");
		expect(await of({ "package-lock.json": "" })).toBe("npm");
		expect(
			await of({ "package.json": '{"packageManager":"yarn@4.1.0"}' }, npm),
		).toBe("yarn");
		expect(
			await of({ "package.json": '{"packageManager":"x; rm"}' }, npm),
		).toBe("npm");
		expect(await of({}, npm)).toBe("npm");
		expect(await of({}, undefined)).toBe("bun");
		// A member of a workspace uses the lockfile of its root.
		const root = await temp({
			".git/HEAD": "",
			"pnpm-lock.yaml": "",
			"apps/a/package.json": "{}",
		});
		expect(projectPackageManager(join(root, "apps/a"), npm)).toBe("pnpm");
		// Not a lockfile above the repository.
		const outer = await temp({ "yarn.lock": "", "repo/.git/HEAD": "" });
		expect(projectPackageManager(join(outer, "repo"), npm)).toBe("npm");
		// Without a repository, only the directory itself is the project.
		const stray = await temp({ "yarn.lock": "", "app/package.json": "{}" });
		expect(projectPackageManager(join(stray, "app"), npm)).toBe("npm");
		expect(projectPackageManager(stray, npm)).toBe("yarn");
	});

	test("npm installs, the others add (#463)", async () => {
		const dir = await temp({
			"package.json": '{"dependencies":{"@afora/core":"*","typebox":"*"}}',
		});
		const args = (manager: "npm" | "pnpm" | "yarn" | "bun") =>
			installCommands(dir, manager, (name) => name).map((item) => item.args);
		const tools = ["@afora/cli", "@afora/mcp"];
		expect(args("npm")).toEqual([["install", "-D", ...tools]]);
		expect(args("pnpm")).toEqual([["add", "-D", ...tools]]);
		expect(args("yarn")).toEqual([["add", "-D", ...tools]]);
		expect(args("bun")).toEqual([["add", "-d", ...tools]]);
	});
});

describe("the root of a workspace (#463)", () => {
	const flags = async (
		manager: "npm" | "pnpm" | "yarn" | "bun",
		files: Record<string, string>,
		agent?: string,
	) =>
		installCommands(await temp(files), manager, (name) => name, {
			userAgent: agent,
		}).map(({ args }) => args.filter((arg) => arg.startsWith("-")).join(" "));
	const MEMBERS = { "package.json": '{"workspaces":["apps/*"]}' };

	test("pnpm gets -w where pnpm-workspace.yaml is, and only there (#463)", async () => {
		expect(
			await flags("pnpm", { "pnpm-workspace.yaml": "packages: [a]\n" }),
		).toEqual(["-w", "-w -D"]);
		expect(await flags("pnpm", MEMBERS)).toEqual(["", "-D"]);
	});

	test("Yarn 1 gets -W, Yarn 2 and later do not (#463)", async () => {
		const V1 = "# yarn lockfile v1\n";
		const berry = "__metadata:\n  version: 8\n";
		expect(await flags("yarn", { ...MEMBERS, "yarn.lock": V1 })).toEqual([
			"-W",
			"-W -D",
		]);
		expect(await flags("yarn", MEMBERS, "yarn/1.22.22 npm/? node/v22")).toEqual(
			["-W", "-W -D"],
		);
		for (const files of [
			{ ...MEMBERS, "yarn.lock": berry },
			{ ...MEMBERS, "yarn.lock": V1, ".yarnrc.yml": "" },
			{
				"package.json": '{"workspaces":["a"],"packageManager":"yarn@4.1.0"}',
				"yarn.lock": V1,
			},
			{ "yarn.lock": V1 },
		]) {
			expect(await flags("yarn", files as Record<string, string>)).toEqual([
				"",
				"-D",
			]);
		}
		for (const manager of ["npm", "bun"] as const) {
			expect((await flags(manager, MEMBERS))[0]).toBe("");
		}
	});

	test("the lines to run by hand have the flag too (#463)", async () => {
		const dir = await temp({
			"pnpm-workspace.yaml": "packages: [a]\n",
			"package.json": '{"packageManager":"pnpm@10.0.0"}',
		});
		const result = await init(dir, ["--agent", "agents"], {
			code: 1,
			output: "",
		});
		expect(result.stderr).toContain("  pnpm add -w @afora/core@");
		expect(result.stderr).toContain("  pnpm add -w -D @afora/cli@");
	});
});

describe("the agent of afora init (#463)", () => {
	test("without a terminal, every client found is set up (#463)", async () => {
		const dir = await temp({ "CLAUDE.md": "", ".codex/config.toml": "" });
		const result = await init(dir, ["--no-install"]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("setting up claude, codex");
	});

	test("without a terminal and with none found, it is a misuse (#463)", async () => {
		const result = await init(await temp(), []);
		expect([result.code, result.spawned]).toEqual([2, []]);
		expect(result.stderr).toContain("--agent claude|agents|cursor|codex");
	});

	test("in a terminal, one client found is not asked about (#463)", async () => {
		const io = { out() {}, err() {}, isTTY: true, cwd: "/p" } as unknown as Io;
		const forward = ["init"];
		const asked = await askAgent(sessionOf(io), forward, {
			AGENTS: ["claude", "codex"],
			detectAgents: async () => ["codex"],
		});
		expect(asked).toBe(true);
		expect(forward).toEqual(["init"]);
	});
});
