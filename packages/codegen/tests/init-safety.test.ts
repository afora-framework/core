import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_STEPS } from "../src";
import { type Agent, applyPlan, initPlan } from "../src/init";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const BUNX = { command: "bunx", args: ["@afora/mcp", "--project", "."] };
const NPX = { command: "npx", args: ["-y", "@afora/mcp", "--project", "."] };

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(
		dirs.map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

async function temp(files: Record<string, string | Uint8Array> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-safety-"));
	dirs.push(dir);
	for (const [path, contents] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), contents);
	}
	return dir;
}

const init = (dir: string, ...args: string[]) =>
	run(dir, "bun", CLI, "init", ...args);
const read = (dir: string, path: string) => readFile(join(dir, path), "utf8");

describe("init writes all of its plan or none of it (#463)", () => {
	test.skipIf(process.getuid?.() === 0)(
		"a target that is not writable is refused before anything is written (#463)",
		async () => {
			const file = await temp({ "package.json": "{}\n" });
			await chmod(join(file, "package.json"), 0o444);
			const readOnly = await init(file, "--agent", "claude");
			expect(readOnly.code).toBe(1);
			expect(readOnly.output).toContain(
				"refused package.json: is not writable",
			);
			expect(readOnly.output).not.toContain("created");
			expect(await readdir(file)).toEqual(["package.json"]);

			const folder = await temp({ ".cursor/x": "" });
			await chmod(join(folder, ".cursor"), 0o555);
			const closed = await init(folder, "--agent", "cursor");
			await chmod(join(folder, ".cursor"), 0o755);
			expect(closed.code).toBe(1);
			expect(closed.output).toContain(
				"refused .cursor/mcp.json: is in a directory that is not writable",
			);
			expect(await readdir(folder)).toEqual([".cursor"]);
		},
		60_000,
	);

	test("a parent that is not a directory is refused before anything is written (#463)", async () => {
		const dir = await temp({ ".codex": "a file\n" });
		const result = await init(dir, "--agent", "codex");
		expect(result.code).toBe(1);
		expect(result.output).toContain(
			"refused .codex/config.toml: is in .codex, which is not a directory",
		);
		expect(await readdir(dir)).toEqual([".codex"]);
	}, 60_000);

	test("each file is told only once it is written (#463)", async () => {
		const dir = await temp({ "package.json": "{}\n" });
		const plan = await initPlan(dir, { agents: ["claude"] });
		// The tree moves between two writes.
		const told: string[] = [];
		await expect(
			applyPlan(dir, plan, (change) => {
				told.push(change.path);
				mkdirSync(join(dir, "CLAUDE.md"));
			}),
		).rejects.toThrow("CLAUDE.md: changed while init ran");
		expect(told).toEqual([".mcp.json"]);
		expect(await read(dir, "package.json")).toBe("{}\n");
	});

	test("a file that is not UTF-8 is refused and keeps its bytes (#463)", async () => {
		const utf16 = new Uint8Array([
			0xff,
			0xfe,
			...new Uint8Array(new Uint16Array([0x41, 0x0a]).buffer),
		]);
		const bare16 = new Uint8Array(new Uint16Array([0x41, 0x0a]).buffer);
		const latin1 = new Uint8Array([0x23, 0x20, 0xe9, 0x0a]);
		for (const [agent, path, bytes] of [
			["agents", "AGENTS.md", utf16],
			["agents", "AGENTS.md", bare16],
			["claude", "CLAUDE.md", latin1],
			["codex", ".codex/config.toml", latin1],
		] as const) {
			const dir = await temp({ [path]: bytes });
			const plan = await initPlan(dir, { agents: [agent] });
			expect(plan.refused).toEqual([{ path, reason: "is not UTF-8" }]);
		}
		const dir = await temp({ "CLAUDE.md": latin1 });
		const result = await init(dir, "--agent", "claude");
		expect(result.code).toBe(1);
		expect(new Uint8Array(await readFile(join(dir, "CLAUDE.md")))).toEqual(
			latin1,
		);
		// A byte order mark is UTF-8, and stays.
		const marked = await temp({ "CLAUDE.md": "\uFEFF# Mine\n" });
		expect((await init(marked, "--agent", "claude")).code).toBe(0);
		expect(await read(marked, "CLAUDE.md")).toStartWith("\uFEFF# Mine\n");
	}, 60_000);
});

describe("the MCP entry runs with what the machine has (#463)", () => {
	const FILES = { claude: ".mcp.json", cursor: ".cursor/mcp.json" } as const;

	/** A PATH with only these commands. */
	const pathOf = (...names: string[]) =>
		temp(Object.fromEntries(names.map((name) => [name, ""])));
	const setUp = async (dir: string, path: string, agents: Agent[]) => {
		const plan = await initPlan(dir, { agents, path });
		expect(plan.refused).toEqual([]);
		await applyPlan(dir, plan);
		return plan;
	};
	const entries = async (dir: string) => ({
		claude: JSON.parse(await read(dir, FILES.claude)).mcpServers.afora,
		cursor: JSON.parse(await read(dir, FILES.cursor)).mcpServers.afora,
		codex: (
			Bun.TOML.parse(await read(dir, ".codex/config.toml")) as {
				mcp_servers: { afora: unknown };
			}
		).mcp_servers.afora,
	});
	const ALL: Agent[] = ["claude", "cursor", "codex"];
	const each = (entry: unknown) => ({
		claude: entry,
		cursor: entry,
		codex: entry,
	});

	test("bunx when it is on the PATH, else npx (#463)", async () => {
		for (const [names, entry] of [
			[["bunx", "npx"], BUNX],
			[["bunx"], BUNX],
			[["npx"], NPX],
			[[], BUNX],
		] as const) {
			const dir = await temp();
			await setUp(dir, await pathOf(...names), ALL);
			expect(await entries(dir)).toEqual(each(entry));
		}
	});

	test("a later run keeps an entry that works, and replaces its own that does not, without --force (#463)", async () => {
		const both = await pathOf("bunx", "npx");
		const node = await pathOf("npx");
		const dir = await temp();
		await setUp(dir, node, ALL);
		const kept = await setUp(dir, both, ALL);
		expect(kept.changes.every((item) => item.action === "unchanged")).toBe(
			true,
		);
		expect(await entries(dir)).toEqual(each(NPX));

		const bun = await temp();
		await setUp(bun, both, ALL);
		await setUp(bun, node, ALL);
		expect(await entries(bun)).toEqual(each(NPX));
	});
});

describe("the afora:check script init wrote (#463)", () => {
	const script = async (dir: string) =>
		JSON.parse(await read(dir, "package.json")).scripts["afora:check"];
	const APP =
		'afora-codegen check && afora-codegen generate --check && afora-codegen schema check "src/app.ts#App"';

	test("a run without --app keeps the application an earlier one named (#463)", async () => {
		const dir = await temp();
		expect(
			(await init(dir, "--agent", "agents", "--app", "src/app.ts#App")).code,
		).toBe(0);
		const again = await init(dir, "--agent", "agents");
		expect(again.code).toBe(0);
		expect(again.output).toContain("unchanged package.json");
		expect(await script(dir)).toBe(APP);
		// Another application is what was asked for; another binary keeps it.
		await init(dir, "--agent", "agents", "--app", "src/b.ts#B");
		expect(await script(dir)).toBe(APP.replace("src/app.ts#App", "src/b.ts#B"));
		const plan = await initPlan(dir, { agents: ["agents"], command: "afora" });
		expect(plan.refused).toEqual([]);
		expect(plan.changes.at(-1)?.contents).toContain(
			'afora schema check \\"src/b.ts#B\\"',
		);
	}, 60_000);

	test("a script that only looks like it is still refused (#463)", async () => {
		for (const text of [
			`${APP} && rm x`,
			APP.replace("src/app.ts#App", "$(x)#App"),
			APP.replace("afora-codegen schema", "afora schema"),
		]) {
			const dir = await temp({
				"package.json": JSON.stringify({ scripts: { "afora:check": text } }),
			});
			const plan = await initPlan(dir, { agents: ["agents"] });
			expect(plan.refused.map((item) => item.path)).toEqual(["package.json"]);
		}
	});

	test("the instruction to run it is for a project with an afora.json (#463)", () => {
		expect(AGENT_STEPS.finish).toStartWith("With afora.json, ");
		expect(AGENT_STEPS.finish).toContain("`afora:check`");
	});
});

describe("the tsconfig.json of an empty folder (#463)", () => {
	test("is written in the same plan, so that generate type-checks (#463)", async () => {
		const dir = await temp({ ".git/HEAD": "", "CLAUDE.md": "# Mine\n" });
		const result = await init(dir);
		expect(result.code).toBe(0);
		expect(result.output).toContain("created tsconfig.json");
		const { compilerOptions, include } = JSON.parse(
			await read(dir, "tsconfig.json"),
		);
		expect(compilerOptions).toMatchObject({ strict: true, noEmit: true });
		expect(include).toEqual(["src"]);
		const again = await init(dir);
		expect(again.code).toBe(0);
		expect(again.output).not.toContain("tsconfig.json");
	}, 60_000);

	test("is never written to a project that exists (#463)", async () => {
		const projects: Record<string, string>[] = [
			{ "package.json": "{}\n" },
			{ "main.py": "" },
			{ "src/a.ts": "" },
			{ "tsconfig.json": "{}\n" },
			{ "jsconfig.json": "{}\n" },
		];
		for (const files of projects) {
			const dir = await temp(files);
			const plan = await initPlan(dir, { agents: ["claude"] });
			expect(plan.changes.map((item) => item.path)).not.toContain(
				"tsconfig.json",
			);
		}
		const refused = await temp({ ".mcp.json": "{ not json" });
		expect((await init(refused, "--agent", "claude")).code).toBe(1);
		expect(await readdir(refused)).toEqual([".mcp.json"]);
	}, 60_000);
});
