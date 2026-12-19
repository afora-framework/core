import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { AGENT_INSTRUCTIONS } from "../src";
import { withCodexServer } from "../src/codex-config";
import { AGENTS, type Agent, detectAgents } from "../src/init";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const SERVER = { command: "bunx", args: ["@afora/mcp", "--project", "."] };

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(
		dirs.map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

async function temp(files: Record<string, string> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-entry-"));
	dirs.push(dir);
	for (const [path, contents] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), contents);
	}
	return dir;
}

async function tree(dir: string): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	for (const entry of await readdir(dir, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		files[relative(dir, path)] = await readFile(path, "utf8");
	}
	return files;
}

const init = (dir: string, ...args: string[]) =>
	run(dir, "bun", CLI, "init", ...args);

/** What each target writes, as docs/cli.md lists it, and a file that tells its client. */
const TARGETS: Readonly<
	Record<Agent, { readonly writes: string[]; readonly found: string }>
> = {
	claude: {
		writes: [".mcp.json", "CLAUDE.md", "package.json"],
		found: "CLAUDE.md",
	},
	agents: { writes: ["AGENTS.md", "package.json"], found: "AGENTS.md" },
	cursor: {
		writes: [".cursor/mcp.json", ".cursor/rules/afora.mdc", "package.json"],
		found: ".cursor/mcp.json",
	},
	codex: {
		writes: [".codex/config.toml", "AGENTS.md", "package.json"],
		found: ".codex/config.toml",
	},
};
const EMPTY: Record<string, string> = {
	"CLAUDE.md": "# Mine\n",
	"AGENTS.md": "# Mine\n",
	".cursor/mcp.json": "{}\n",
	".codex/config.toml": 'model = "o5"\n',
};

describe("the targets of init (#463)", () => {
	for (const agent of AGENTS) {
		const { writes, found } = TARGETS[agent];
		test(`--agent ${agent} in an empty folder writes the files of docs/cli.md, and a re-run changes nothing (#463)`, async () => {
			const dir = await temp();
			expect((await init(dir, "--agent", agent)).code).toBe(0);
			const files = await tree(dir);
			expect(Object.keys(files).sort()).toEqual(
				[...writes, "tsconfig.json"].sort(),
			);
			const again = await init(dir, "--agent", agent);
			expect(again.code).toBe(0);
			for (const path of writes) {
				expect(again.output).toContain(`unchanged ${path}`);
			}
			expect(await tree(dir)).toEqual(files);
			const docs = await readFile(
				resolve(import.meta.dir, "../../../docs/cli.md"),
				"utf8",
			);
			const row = docs
				.split("\n")
				.find((line) => line.startsWith(`| \`${agent}\``));
			for (const path of writes) {
				if (path !== "package.json") expect(row).toContain(`\`${path}\``);
			}
		}, 60_000);

		test(`${agent} is detected from ${found}, and a re-run changes nothing (#463)`, async () => {
			const dir = await temp({ [found]: EMPTY[found] as string });
			const first = await init(dir);
			expect(first.code).toBe(0);
			expect(first.output).toContain(`setting up ${agent}`);
			const files = await tree(dir);
			expect(Object.keys(files).sort()).toEqual(
				[...writes, "tsconfig.json"].sort(),
			);
			expect((await init(dir)).code).toBe(0);
			const after = await tree(dir);
			// Once written, AGENTS.md is part of what codex reads: still one agent.
			expect(after).toEqual(files);
		}, 60_000);
	}

	test("several clients found are all set up, in one plan: one refusal writes nothing (#463)", async () => {
		const dir = await temp({
			"CLAUDE.md": "# Mine\n",
			".codex/config.toml": "",
			".cursor/mcp.json": "{}\n",
		});
		const result = await init(dir);
		expect(result.code).toBe(0);
		expect(result.output).toContain("setting up claude, cursor, codex");
		expect(Object.keys(await tree(dir)).sort()).toEqual([
			".codex/config.toml",
			".cursor/mcp.json",
			".cursor/rules/afora.mdc",
			".mcp.json",
			"AGENTS.md",
			"CLAUDE.md",
			"package.json",
			"tsconfig.json",
		]);

		const broken = await temp({
			"CLAUDE.md": "# Mine\n",
			".cursor/mcp.json": "{ not json",
		});
		const before = await tree(broken);
		const refused = await init(broken);
		expect(refused.code).toBe(1);
		expect(refused.output).toContain("refused .cursor/mcp.json");
		expect(await tree(broken)).toEqual(before);
	}, 60_000);

	test("with nothing to detect and no --agent, init is a misuse that says what it looks for (#463)", async () => {
		const dir = await temp({ "README.md": "hi\n" });
		const result = await init(dir);
		expect(result.code).toBe(2);
		expect(result.output).toContain(
			"init found no CLAUDE.md, AGENTS.md, .cursor or .codex: give --agent claude|agents|cursor|codex.",
		);
		expect(await tree(dir)).toEqual({ "README.md": "hi\n" });
	}, 60_000);

	test("detectAgents: codex reads AGENTS.md, so both are one; the home directory is never a project (#463)", async () => {
		const dir = await temp({ "AGENTS.md": "", ".codex/config.toml": "" });
		expect(await detectAgents(dir)).toEqual(["codex"]);
		expect(await detectAgents(dir, dir)).toEqual([]);
		const link = await temp({ "AGENTS.md": "# Mine\n" });
		await symlink("AGENTS.md", join(link, "CLAUDE.md"));
		expect(await detectAgents(link)).toEqual(["claude", "agents"]);
		expect((await init(link)).code).toBe(0);
		const text = await readFile(join(link, "AGENTS.md"), "utf8");
		expect(text.split("<!-- afora:begin")).toHaveLength(2);
	}, 60_000);
});

describe("the .codex/config.toml of init (#463)", () => {
	test("the MCP entry is valid TOML, merged without losing a key or a comment (#463)", async () => {
		const mine = `# my settings
model = "o5"   # the model
approval_policy = 'on-request'
notes = """
[mcp_servers.afora]
not a table
"""

[mcp_servers.other] # another server
command = "node"
args = [
	"a.js", # ]
	"[mcp_servers.afora]",
]

[mcp_servers.other.env]
KEY = "v"

[[profiles.list]]
name = "x"
`;
		const dir = await temp({ ".codex/config.toml": mine });
		expect((await init(dir, "--agent", "codex")).code).toBe(0);
		const text = await readFile(join(dir, ".codex/config.toml"), "utf8");
		expect(text).toStartWith(mine);
		const before = Bun.TOML.parse(mine) as Record<string, object>;
		expect(Bun.TOML.parse(text)).toEqual({
			...before,
			mcp_servers: { ...before.mcp_servers, afora: SERVER },
		});
		expect((await init(dir, "--agent", "codex")).output).toContain(
			"unchanged .codex/config.toml",
		);
	}, 60_000);

	const merged = (text: string | undefined, force = false) => {
		const result = withCodexServer(text, SERVER, force);
		if (typeof result !== "string") throw new Error(result.refuse);
		return result;
	};
	const refusal = (text: string, force = false) => {
		const result = withCodexServer(text, SERVER, force);
		return typeof result === "string" ? undefined : result.refuse;
	};

	test("an entry that runs the same server is left as it is, with the keys beside it (#463)", () => {
		for (const text of [
			`[mcp_servers.afora]\nstartup_timeout_sec = 20\ncommand = 'bunx' # c\nargs = [ "@afora/mcp",\n  "--project", '.', ]\n`,
			`[ mcp_servers . "afora" ]\r\ncommand = "bunx"\r\nargs = ["@afora/mcp", "--project", "."]\r\n`,
		]) {
			expect(merged(text)).toBe(text);
			expect(merged(text, true)).toBe(text);
		}
	});

	test("an entry changed by hand is refused, and --force replaces only command and args (#463)", () => {
		const text = `[mcp_servers.afora]
# keep me
command = "npx" # old
startup_timeout_sec = 20
args = [
	"@afora/mcp",
]

[mcp_servers.afora.env]
A = "1"

[tui]
x = 1
`;
		expect(refusal(text)).toContain("pass --force to replace it");
		const forced = merged(text, true);
		expect(forced).toContain("# keep me");
		expect(forced).toContain("# old");
		expect(Bun.TOML.parse(forced)).toEqual({
			mcp_servers: {
				afora: { ...SERVER, startup_timeout_sec: 20, env: { A: "1" } },
			},
			tui: { x: 1 },
		});
		expect(merged(forced)).toBe(forced);
		// Only a subtable, or an empty table: the keys are added to it.
		for (const bare of [
			"[mcp_servers.afora]\n",
			"[mcp_servers.afora]",
			'[mcp_servers.afora.env]\nA = "1"\n',
		]) {
			expect(refusal(bare)).toContain("--force");
			const full = merged(bare, true);
			const parsed = Bun.TOML.parse(full) as {
				mcp_servers: { afora: object };
			};
			expect(parsed.mcp_servers.afora).toMatchObject(SERVER);
			expect(merged(full)).toBe(full);
		}
	});

	test("what cannot be merged safely is refused, even with --force (#463)", () => {
		for (const text of [
			'mcp_servers = { other = { command = "x" } }\n',
			'mcp_servers.other.command = "x"\n',
			'[mcp_servers]\nafora = { command = "x" }\n',
			'[mcp_servers]\nafora.command = "x"\n',
			"[[mcp_servers]]\na = 1\n",
			"[[mcp_servers.afora]]\na = 1\n",
			'[mcp_servers.afora]\nurl = "https://example.com"\n',
			'[mcp_servers.afora]\ncommand = "x"\n[mcp_servers.afora]\ncommand = "y"\n',
			'[mcp_servers.afora]\ncommand = "x"\ncommand = "y"\n',
			'model = "open\n',
			'model = """open\n',
			"args = [1, 2\n",
			"args = [1, 2}\n",
			"just words\n",
			"[unclosed\n",
			"[a] b\n",
			"= 1\n",
			"key =\n",
		]) {
			expect(`${text}: ${refusal(text, true) ?? "merged"}`).not.toBe(
				`${text}: merged`,
			);
			expect(refusal(text)).toBeDefined();
		}
	});

	test("a file with no server gets one at its end, in the line ends it has (#463)", () => {
		expect(Bun.TOML.parse(merged(undefined))).toEqual({
			mcp_servers: { afora: SERVER },
		});
		expect(merged("")).toBe(merged(undefined));
		const windows = merged('model = "o5"\r\n');
		expect(windows.replaceAll("\r\n", "")).not.toContain("\n");
		expect(Bun.TOML.parse(merged('[mcp_servers]\n[a]\nb = "c"'))).toEqual({
			mcp_servers: { afora: SERVER },
			a: { b: "c" },
		});
	});

	test("a .codex that leads out of the project is refused, and nothing is written (#463)", async () => {
		const outside = await temp({ "config.toml": "" });
		const dir = await temp();
		await symlink(outside, join(dir, ".codex"));
		const result = await init(dir, "--agent", "codex");
		expect(result.code).toBe(1);
		expect(result.output).toContain(
			"refused .codex/config.toml: resolves outside the project",
		);
		expect(await readFile(join(outside, "config.toml"), "utf8")).toBe("");
		expect((await readdir(dir)).sort()).toEqual([".codex"]);
	}, 60_000);
});

describe("one source of instructions (#463)", () => {
	/** The lines between the markers. */
	const blockOf = (text: string) =>
		(
			/<!-- afora:begin[^\n]*\n([\s\S]*?)\n<!-- afora:end -->/.exec(
				text,
			)?.[1] ?? ""
		).split("\n");

	test("CLAUDE.md, AGENTS.md and the Cursor rule hold the same lines, at most 8 (#463)", async () => {
		const blocks: string[][] = [];
		for (const [agent, path] of [
			["claude", "CLAUDE.md"],
			["agents", "AGENTS.md"],
			["codex", "AGENTS.md"],
			["cursor", ".cursor/rules/afora.mdc"],
		] as const) {
			const dir = await temp();
			expect((await init(dir, "--agent", agent)).code).toBe(0);
			blocks.push(blockOf(await readFile(join(dir, path), "utf8")));
		}
		const expected = [
			"## afora",
			...AGENT_INSTRUCTIONS.map((line) => `- ${line}`),
		];
		for (const block of blocks) {
			expect(block).toEqual(expected);
			expect(block.length).toBeGreaterThanOrEqual(5);
			expect(block.length).toBeLessThanOrEqual(8);
		}
	}, 60_000);

	test("afora_docs appears only in the line that says when to read docs (#463)", () => {
		const lines = AGENT_INSTRUCTIONS.filter((line) =>
			line.includes("afora_docs"),
		);
		expect(lines).toHaveLength(1);
		// A card by `need` before a page (#465).
		expect(lines[0]).toContain("with `need` first");
	});

	test("the block a 27.1 init wrote is replaced on a re-run, the rest kept (#463)", async () => {
		const dir = await temp({
			"CLAUDE.md":
				"Mine.\n\n<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->\n## afora\n\nThis project describes its application in `afora.json`.\n\n- Read the documentation of the installed version with `afora_docs` rather than answering from memory.\n<!-- afora:end -->\n\nAlso mine.\n",
		});
		expect((await init(dir, "--agent", "claude")).code).toBe(0);
		const text = await readFile(join(dir, "CLAUDE.md"), "utf8");
		expect(text).toStartWith("Mine.\n\n<!-- afora:begin");
		expect(text).toEndWith("<!-- afora:end -->\n\nAlso mine.\n");
		expect(text).not.toContain("rather than answering from memory");
		expect(blockOf(text)).toHaveLength(AGENT_INSTRUCTIONS.length + 1);
	}, 60_000);
});
