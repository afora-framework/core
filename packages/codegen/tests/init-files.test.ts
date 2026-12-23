import { afterAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
	type Agent,
	applyPlan,
	detectAgents,
	initPlan,
	isStartedByInit,
} from "../src/init";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const SERVER = { command: "bunx", args: ["@afora/mcp", "--project", "."] };
const BEGIN =
	"<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->";
const END = "<!-- afora:end -->";

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(
		dirs.map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

async function temp(files: Record<string, string> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-files-"));
	dirs.push(dir);
	for (const [path, contents] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), contents);
	}
	return dir;
}

const read = (dir: string, path: string) => readFile(join(dir, path), "utf8");

/** Plans and writes in this process, with both commands of the MCP entry unknown. */
async function setUp(dir: string, agents: Agent[], force = false) {
	const plan = await initPlan(dir, { agents, force, path: "" });
	await applyPlan(dir, plan);
	return plan;
}

describe("a write of init replaces a file whole (#463)", () => {
	test.skipIf(process.platform === "win32")(
		"one that stops midway leaves the file as it was, and no other (#463)",
		async () => {
			const pkg = `${JSON.stringify({ name: "mine", description: "x".repeat(40_000), scripts: {} }, null, 2)}\n`;
			const dir = await temp({ "package.json": pkg });
			// The size limit of a file stops the write of package.json, after the first ones.
			const result = await run(
				dir,
				"/bin/bash",
				"-c",
				`trap '' XFSZ; ulimit -f 8; export BUN_RUNTIME_TRANSPILER_CACHE_PATH=0; exec "$0" "$@"`,
				process.execPath,
				CLI,
				"init",
				"--agent",
				"claude",
			);
			expect(result.code).toBe(1);
			expect(result.output).toContain("package.json: could not be written");
			expect(await read(dir, "package.json")).toBe(pkg);
			expect((await readdir(dir)).sort()).toEqual([
				".mcp.json",
				"CLAUDE.md",
				"package.json",
			]);
		},
		60_000,
	);

	test.skipIf(process.platform === "win32")(
		"the mode of the file stays, and a link still leads to it (#463)",
		async () => {
			const dir = await temp({ "notes/agents.md": "# Mine\n" });
			await chmod(join(dir, "notes/agents.md"), 0o640);
			await symlink("notes/agents.md", join(dir, "AGENTS.md"));
			await setUp(dir, ["agents"]);
			expect(await read(dir, "notes/agents.md")).toContain(END);
			expect((await stat(join(dir, "notes/agents.md"))).mode & 0o777).toBe(
				0o640,
			);
			expect(await readdir(join(dir, "notes"))).toEqual(["agents.md"]);
		},
	);

	test("a file that changed, appeared or left since it was read is refused, and stays (#463)", async () => {
		const moves: [string, (dir: string) => Promise<unknown>][] = [
			["changed", (dir) => writeFile(join(dir, "CLAUDE.md"), "new\n")],
			["left", (dir) => rm(join(dir, "CLAUDE.md"))],
			["appeared", (dir) => writeFile(join(dir, ".mcp.json"), "{}")],
		];
		for (const [name, move] of moves) {
			const dir = await temp({ "CLAUDE.md": "old\n" });
			const plan = await initPlan(dir, { agents: ["claude"] });
			await move(dir);
			const before = await readdir(dir);
			await expect(applyPlan(dir, plan)).rejects.toThrow(
				"changed while init ran; run it again",
			);
			// Found before the first write.
			expect([name, await readdir(dir)]).toEqual([name, before]);
		}
		// And right before the write of each file.
		const dir = await temp({ "CLAUDE.md": "old\n" });
		const plan = await initPlan(dir, { agents: ["claude"] });
		const { writeFileSync } = await import("node:fs");
		await expect(
			applyPlan(dir, plan, () =>
				writeFileSync(join(dir, "CLAUDE.md"), "new\n"),
			),
		).rejects.toThrow("CLAUDE.md: changed while init ran; run it again");
		expect(await read(dir, "CLAUDE.md")).toBe("new\n");
		expect((await readdir(dir)).sort()).toEqual([".mcp.json", "CLAUDE.md"]);
	});
});

describe("the markers of the instructions (#463)", () => {
	test("anything but one pair, in order, is refused (#463)", async () => {
		const pair = `${BEGIN}\nold\n${END}\n`;
		for (const text of [
			`${BEGIN}\nopen\n# Mine\n${pair}`,
			`${pair}mine\n${pair}`,
			`${pair}mine\n${END}\n`,
			`${END}\nmine\n${BEGIN}\n`,
			`${BEGIN}\nmine\n`,
			`<!-- afora:begin -->\nmine\n`,
			// A marker with text on its line, inside what would be replaced.
			`${BEGIN}\nold\n${END} mine\nmine\n${END}\n`,
			`${BEGIN}\nold\nmine ${BEGIN}\nold\n${END}\n`,
			`${BEGIN}\r\nold\r\nmine\r\n  ${BEGIN}\r\nold\r\n${END}\r\n`,
		]) {
			const dir = await temp({ "CLAUDE.md": text });
			const plan = await initPlan(dir, { agents: ["claude"], force: true });
			expect(plan.refused).toEqual([
				{
					path: "CLAUDE.md",
					reason: expect.stringMatching(
						/afora:begin or afora:end marker .* each alone on its line/,
					),
				},
			]);
		}
		const dir = await temp({ "CLAUDE.md": `Mine\n${pair}Also mine\n` });
		await setUp(dir, ["claude"]);
		const text = await read(dir, "CLAUDE.md");
		expect(text).toStartWith(`Mine\n${BEGIN}\n## afora`);
		expect(text).toEndWith(`${END}\nAlso mine\n`);
	});

	test("a marker named within a line is text: the one pair is replaced, and the rest stays", async () => {
		const above = `The block is between \`${BEGIN}\` and \`${END}\`.\r\n\r\n`;
		const below = `\nKeep \`<!-- afora:begin ... -->\` and \`${END}\` as they are.\n`;
		const dir = await temp({
			"CLAUDE.md": `${above}${BEGIN}\r\nold\r\n${END}\r\n${below}`,
		});
		expect((await setUp(dir, ["claude"])).refused).toEqual([]);
		const text = await read(dir, "CLAUDE.md");
		expect(text).toStartWith(`${above}${BEGIN}\n## afora`);
		expect(text).toEndWith(`${END}\n${below}`);
		expect(text).not.toContain("old");
		await setUp(dir, ["claude"]);
		expect(await read(dir, "CLAUDE.md")).toBe(text);

		// With no pair, the block is added after the text.
		const named = await temp({ "CLAUDE.md": above });
		expect((await setUp(named, ["claude"])).refused).toEqual([]);
		expect(await read(named, "CLAUDE.md")).toStartWith(above);
	});
});

describe("the home directory, however it is spelled (#463)", () => {
	test.skipIf(process.platform === "win32")(
		"nothing is detected in it through a link, on either side (#463)",
		async () => {
			const base = await temp({ "real/me/.codex/config.toml": "" });
			await symlink(join(base, "real"), join(base, "link"));
			const real = join(base, "real/me");
			const linked = join(base, "link/me");
			expect(await detectAgents(real, linked)).toEqual([]);
			expect(await detectAgents(linked, real)).toEqual([]);
			expect(await detectAgents(real, join(base, "nobody"))).toEqual(["codex"]);
		},
	);
});

describe("JSON is edited as text (#463)", () => {
	const mcp = async (text: string, force = false) => {
		const dir = await temp({ ".mcp.json": text, "package.json": "{}" });
		const plan = await setUp(dir, ["claude"], force);
		return { refused: plan.refused, text: await read(dir, ".mcp.json") };
	};

	test("what init does not add keeps its bytes (#463)", async () => {
		const head =
			'{\r\n  "n": 12345678901234567890,  "f": 1.0,\r\n  "a": 1, "a": 2,\r\n  "__proto__": {"k": "\\u0041"},\r\n  "mcpServers": {\r\n    "first": {"command": "one"}';
		const tail = "\r\n  }\r\n}";
		const result = await mcp(head + tail);
		expect(result.refused).toEqual([]);
		expect(result.text).toStartWith(`${head},\r\n    "afora": {\r\n      "`);
		expect(result.text).toEndWith(`\r\n    }${tail}`);
		expect(result.text.replaceAll("\r\n", "")).not.toContain("\n");
		expect(JSON.parse(result.text).mcpServers).toEqual({
			first: { command: "one" },
			afora: SERVER,
		});
	});

	test("every layout stays valid, and a second run changes nothing (#463)", async () => {
		for (const text of [
			"{}",
			"{ }\n",
			"{\n}\n",
			'{"a":"}{,\\"mcpServers\\":"}',
			'{"mcpServers":{}}',
			'{ "mcpServers" : { } , "b" : [ { "x" : "]" } ] }',
			'{\n    "mcpServers": {\n    }\n}\n',
			'{\n\t"a": {\n\t\t"b": []\n\t}\n}\n',
			'{"\\u006dcpServers":{"x":{"command":"y"}}}',
		]) {
			const { refused, text: next } = await mcp(text);
			expect(refused).toEqual([]);
			const before = JSON.parse(text);
			expect(JSON.parse(next)).toEqual({
				...before,
				mcpServers: { ...before.mcpServers, afora: SERVER },
			});
			expect((await mcp(next)).text).toBe(next);
		}
		expect((await mcp("{}\n")).text).toBe(
			`${JSON.stringify({ mcpServers: { afora: SERVER } }, null, "\t")}\n`,
		);
		expect(
			(await mcp('{\n  "mcpServers": {\n    "x": {}\n  }\n}\n')).text,
		).toBe(
			`${JSON.stringify({ mcpServers: { x: {}, afora: SERVER } }, null, 2)}\n`,
		);
	});

	test("a key init writes under that is there twice, or is not an object, is refused (#463)", async () => {
		for (const [text, reason] of [
			[
				'{"mcpServers":{"a":{}},"mcpServers":{"b":{}}}',
				'"mcpServers" is there twice',
			],
			[
				'{"mcpServers":{"afora":{},"afora":{}}}',
				'"mcpServers.afora" is there twice',
			],
			['{"mcpServers":[]}', '"mcpServers" is not an object'],
			["[]", "is not a JSON object"],
			['{"a":1 /* c */}', "is not valid JSON"],
		] as const) {
			const result = await mcp(text, true);
			expect(result.refused).toEqual([
				{ path: ".mcp.json", reason: expect.stringContaining(reason) },
			]);
			expect(result.text).toBe(text);
		}
	});

	test("package.json keeps its layout too (#463)", async () => {
		const pkg =
			'{\r\n   "name": "x", "version": "1.0.0",\r\n   "scripts": {"test": "t"}\r\n}';
		const dir = await temp({ "package.json": pkg });
		await setUp(dir, ["agents"]);
		expect(await read(dir, "package.json")).toBe(
			pkg.replace(
				'"t"}',
				'"t", "afora:check": "afora-codegen check && afora-codegen generate --check"}',
			),
		);
	});
});

describe("an afora entry with more than a command (#463)", () => {
	const entryOf = async (entry: object, force = false, path = "") => {
		const text = JSON.stringify({ mcpServers: { afora: entry } }, null, 2);
		const dir = await temp({ ".mcp.json": text, "package.json": "{}" });
		const plan = await initPlan(dir, { agents: ["claude"], force, path });
		await applyPlan(dir, plan);
		const after = await read(dir, ".mcp.json");
		return {
			refused: plan.refused.length > 0,
			same: after === text,
			entry: JSON.parse(after).mcpServers.afora,
		};
	};

	test("is left as it is when it runs the same server (#463)", async () => {
		for (const entry of [
			{ ...SERVER, env: { TOKEN: "t" } },
			{ type: "stdio", ...SERVER, env: {} },
			{ args: SERVER.args, command: SERVER.command },
		]) {
			for (const force of [false, true]) {
				const result = await entryOf(entry, force);
				expect([result.refused, result.same]).toEqual([false, true]);
			}
		}
	});

	test("keeps its env when --force, or a machine without its command, changes what it runs (#463)", async () => {
		const env = { TOKEN: "t" };
		const other = { command: "node", env, args: ["x.js"], type: "stdio" };
		expect((await entryOf(other)).refused).toBe(true);
		expect((await entryOf(other, true)).entry).toEqual({ ...other, ...SERVER });
		expect((await entryOf({ env }, true)).entry).toEqual({ env, ...SERVER });
		// What is reached by URL is replaced, and only its env kept.
		const remote = { type: "http", url: "https://example.com", env };
		expect((await entryOf(remote)).refused).toBe(true);
		expect((await entryOf(remote, true)).entry).toEqual({ ...SERVER, env });
		expect((await entryOf({ ...SERVER, type: "http" })).refused).toBe(true);

		const node = await temp({ npx: "" });
		const moved = await entryOf({ ...SERVER, env }, false, node);
		expect([moved.refused, moved.entry.command, moved.entry.env]).toEqual([
			false,
			"npx",
			env,
		]);
	});
});

describe("a project init started, and did not finish (#463)", () => {
	const PKG = JSON.stringify({
		private: true,
		scripts: { "afora:check": "afora check && afora generate --check" },
	});

	test("is told by what it has (#463)", async () => {
		const fresh = await temp();
		expect(await isStartedByInit(fresh)).toBe(true);
		await setUp(fresh, ["claude"]);
		expect(await isStartedByInit(fresh)).toBe(true);
		// The tsconfig.json init wrote still needs TypeScript, whatever was added since.
		await writeFile(join(fresh, "afora.json"), "{}");
		await writeFile(
			join(fresh, "package.json"),
			JSON.stringify({ name: "x", dependencies: { hono: "4" } }),
		);
		expect(await isStartedByInit(fresh)).toBe(true);

		for (const [files, started] of [
			[{ "package.json": PKG }, true],
			[{ "package.json": PKG, "bun.lock": "", "node_modules/x": "" }, true],
			[{ "package.json": PKG, "tsconfig.json": "{}" }, true],
			[{ "package.json": PKG, "index.js": "" }, false],
			[{ "package.json": PKG, "jsconfig.json": "{}" }, false],
			[{ "package.json": '{"name":"x"}', "tsconfig.json": "{}" }, false],
			[{ "package.json": "{}" }, false],
			[{ "package.json": "{ not json" }, false],
			[{ "index.js": "" }, false],
		] as [Record<string, string>, boolean][]) {
			const dir = await temp(files);
			expect([files, await isStartedByInit(dir)]).toEqual([files, started]);
		}
	});

	test("gets the tsconfig.json it lacks (#463)", async () => {
		const dir = await temp({ "package.json": PKG, "bun.lock": "" });
		await setUp(dir, ["claude"]);
		expect(JSON.parse(await read(dir, "tsconfig.json")).include).toEqual([
			"src",
		]);
		const js = await temp({ "package.json": PKG, "index.js": "" });
		await setUp(js, ["claude"]);
		expect(await readdir(js)).not.toContain("tsconfig.json");
	});
});

describe("init --dry-run prints what init sets, not the file (#463)", () => {
	test("no text of the files that are there (#463)", async () => {
		const secret = "s3cret";
		const dir = await temp({
			".mcp.json": `{"mcpServers":{"db":{"env":{"T":"${secret}"}}}}`,
			".cursor/mcp.json": `{"mcpServers":{"afora":{"command":"x","env":{"T":"${secret}"},"args":[]}}}`,
			".codex/config.toml": `[mcp_servers.x.env]\nT = "${secret}"\n`,
			"CLAUDE.md": `${secret}\n`,
			"AGENTS.md": `${secret}\n`,
			"package.json": `{"config":{"t":"${secret}"},"scripts":{"afora:check":"T=${secret} x"}}`,
		});
		const result = await run(dir, "bun", CLI, "init", "--dry-run", "--force");
		expect(result.code).toBe(0);
		expect(result.output).not.toContain(secret);
		for (const line of [
			"would update .mcp.json, setting:\n{",
			"would update .cursor/mcp.json, setting:\n{",
			"would update .codex/config.toml, setting:\n[mcp_servers.afora]\ncommand = ",
			`would update CLAUDE.md, setting:\n${BEGIN}`,
			'would update package.json, setting:\n{\n\t"scripts": {\n\t\t"afora:check"',
			"would create .cursor/rules/afora.mdc:\n---",
		]) {
			expect(result.output).toContain(line);
		}
	}, 60_000);
});

describe("where init writes a file", () => {
	test("the file beside is never more open than the one it replaces", async () => {
		const dir = await temp({
			"package.json": JSON.stringify({ notes: "x".repeat(16_000_000) }),
		});
		await chmod(join(dir, "package.json"), 0o600);
		const seen = new Set<number>();
		let running = true;
		const done = run(dir, "bun", CLI, "init", "--agent", "agents").finally(
			() => {
				running = false;
			},
		);
		while (running) {
			for (const name of readdirSync(dir)) {
				if (!name.endsWith(".tmp")) continue;
				const stats = statSync(join(dir, name), { throwIfNoEntry: false });
				// The one of package.json, not of the new AGENTS.md.
				if (stats && stats.size > 100_000) seen.add(stats.mode & 0o777);
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
		expect((await done).code).toBe(0);
		expect([...seen].filter((mode) => mode !== 0o600)).toEqual([]);
	}, 60_000);

	test.skipIf(process.getuid?.() === 0)(
		"a directory that takes no new file still has its files written, in place",
		async () => {
			const dir = await temp({
				"AGENTS.md": "Mine.\n",
				"package.json": '{ "name": "app" }\n',
				"tsconfig.json": "{}\n",
			});
			await chmod(dir, 0o555);
			try {
				expect((await setUp(dir, ["agents"])).refused).toEqual([]);
				expect((await readdir(dir)).sort()).toEqual([
					"AGENTS.md",
					"package.json",
					"tsconfig.json",
				]);
				expect(await read(dir, "AGENTS.md")).toStartWith(
					"Mine.\n\n<!-- afora:begin",
				);
				expect(await read(dir, "package.json")).toContain("afora:check");
			} finally {
				await chmod(dir, 0o755);
			}
		},
	);
});

describe("a write of init in place that fails", () => {
	const old = '{ "name": "app" }\n';
	const refused = (code: string) => Object.assign(new Error(code), { code });
	/** Applies a plan where `failing` is refused and a write over package.json stops midway, `times` times. */
	async function stopped(failing: "open" | "rename", times: number) {
		const dir = await realpath(await temp({ "package.json": old }));
		const target = join(dir, "package.json");
		const plan = await initPlan(dir, { agents: ["agents"] });
		const real = { ...(await import("node:fs/promises")) };
		let left = times;
		mock.module("node:fs/promises", () => ({
			...real,
			[failing]: async (...args: [string, string]) => {
				if (args.some((path) => basename(String(path)) === "package.json")) {
					throw refused("EBUSY");
				}
				if (failing === "open" && args[0].endsWith(".tmp")) {
					throw refused("EACCES");
				}
				return (real[failing] as (...all: unknown[]) => unknown)(...args);
			},
			writeFile: async (path: string, contents: string | Uint8Array) => {
				if (path === target && left-- > 0) {
					await real.writeFile(path, contents.slice(0, 5));
					throw refused("ENOSPC");
				}
				return real.writeFile(path, contents);
			},
		}));
		try {
			const error = await applyPlan(dir, plan).then(
				() => undefined,
				(caught: Error) => caught,
			);
			const files = await real.readdir(dir);
			return {
				message: error?.message ?? "",
				beside: files.filter((name) => name.endsWith(".tmp")),
				text: await real.readFile(target, "utf8"),
				read: (name: string) => real.readFile(join(dir, name), "utf8"),
				planned: plan.changes.find(({ path }) => path === "package.json")
					?.contents,
			};
		} finally {
			mock.module("node:fs/promises", () => real);
		}
	}

	test("after a rename that failed keeps the complete file beside, and names it", async () => {
		const result = await stopped("rename", 1);
		expect(result.message).toContain("package.json: could not be written");
		expect(result.message).toContain("ENOSPC");
		expect(result.beside).toHaveLength(1);
		const [beside = ""] = result.beside;
		expect(result.message).toContain(beside);
		expect(await result.read(beside)).toBe(result.planned as string);
	});

	test("with no file beside puts the old text back", async () => {
		const result = await stopped("open", 1);
		expect(result.message).toContain("package.json: could not be written");
		expect(result.message).not.toContain("cut short");
		expect(result.beside).toEqual([]);
		expect(result.text).toBe(old);

		// When that fails too, the error says so.
		const cut = await stopped("open", 2);
		expect(cut.message).toContain("cut short");
	});
});
