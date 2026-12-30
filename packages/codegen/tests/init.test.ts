import { afterAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { Glob } from "bun";
import { applyPlan, initPlan } from "../src/init";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const ROOT = resolve(import.meta.dir, "../../..");

const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(
		dirs.map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

async function temp(files: Record<string, string> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-init-"));
	dirs.push(dir);
	for (const [path, contents] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), contents);
	}
	return dir;
}

/** Every file under `dir` with its contents. */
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

const SERVER = { command: "bunx", args: ["@afora/mcp", "--project", "."] };

describe("afora-codegen init --agent (#309)", () => {
	test("a mistyped client gets the one meant", async () => {
		const result = await init(await temp(), "--agent", "calude");
		expect(result.code).toBe(2);
		expect(result.output).toContain('Did you mean "claude"?');
	});

	test("a far-off name and a missing value keep the old message", async () => {
		const expected = "init needs --agent claude|agents|cursor.";
		const farOff = await init(await temp(), "--agent", "unrelated");
		const missing = await init(await temp(), "--agent");
		expect(farOff.output).toStartWith(expected);
		expect(missing.output).toStartWith(expected);
	});

	test("claude in an empty project writes the MCP entry, the instructions and the script; a second run changes nothing (#309)", async () => {
		const dir = await temp();
		const first = await init(dir, "--agent", "claude");
		expect(first.code).toBe(0);
		const files = await tree(dir);
		expect(Object.keys(files).sort()).toEqual([
			".mcp.json",
			"CLAUDE.md",
			"package.json",
		]);
		expect(JSON.parse(files[".mcp.json"] as string)).toEqual({
			mcpServers: { afora: SERVER },
		});
		const instructions = files["CLAUDE.md"] as string;
		expect(instructions).toContain("<!-- afora:begin");
		expect(instructions).toContain("<!-- afora:end -->");
		expect(instructions).toContain("afora_spec_validate");
		expect(instructions).toContain("afora_generate");
		expect(instructions).toContain("Never edit");
		expect(instructions).toContain("schema check");
		expect(JSON.parse(files["package.json"] as string).scripts).toEqual({
			"afora:check": "afora-codegen check && afora-codegen generate --check",
		});
		expect(instructions).toContain("afora:check");
		expect(instructions).not.toContain("run check");

		const second = await init(dir, "--agent", "claude");
		expect(second.code).toBe(0);
		expect(second.output).toContain("unchanged .mcp.json");
		expect(await tree(dir)).toEqual(files);
	}, 60_000);

	test("agents and cursor write their own files; --app adds schema check to the script (#309)", async () => {
		const agents = await temp();
		expect((await init(agents, "--agent", "agents")).code).toBe(0);
		expect(Object.keys(await tree(agents)).sort()).toEqual([
			"AGENTS.md",
			"package.json",
		]);
		const cursor = await temp();
		const result = await init(
			cursor,
			"--agent",
			"cursor",
			"--app",
			"src/domain/application.ts#App",
		);
		expect(result.code).toBe(0);
		const files = await tree(cursor);
		expect(Object.keys(files).sort()).toEqual([
			".cursor/mcp.json",
			".cursor/rules/afora.mdc",
			"package.json",
		]);
		expect(files[".cursor/rules/afora.mdc"]).toStartWith("---\n");
		expect(
			JSON.parse(files["package.json"] as string).scripts["afora:check"],
		).toBe(
			'afora-codegen check && afora-codegen generate --check && afora-codegen schema check "src/domain/application.ts#App"',
		);
	}, 60_000);

	test("an existing .mcp.json keeps its other servers, and the instructions their other text (#309)", async () => {
		const other = { command: "node", args: ["other.js"] };
		const dir = await temp({
			".mcp.json": `${JSON.stringify({ mcpServers: { other } }, null, 2)}\n`,
			"CLAUDE.md": "# My project\n\nKeep this.\n",
			"package.json": `${JSON.stringify({ name: "app", scripts: { test: "bun test" } }, null, 2)}\n`,
		});
		expect((await init(dir, "--agent", "claude")).code).toBe(0);
		const files = await tree(dir);
		const mcp = JSON.parse(files[".mcp.json"] as string);
		expect(mcp.mcpServers).toEqual({ other, afora: SERVER });
		// The indentation of the file is kept.
		expect(files[".mcp.json"]).toContain('\n  "mcpServers"');
		expect(files["CLAUDE.md"]).toStartWith(
			"# My project\n\nKeep this.\n\n<!-- afora:begin",
		);
		const pkg = JSON.parse(files["package.json"] as string);
		expect(pkg.name).toBe("app");
		expect(pkg.scripts.test).toBe("bun test");
		expect(pkg.scripts["afora:check"]).toContain("afora-codegen check");
		expect((await init(dir, "--agent", "claude")).code).toBe(0);
		expect(await tree(dir)).toEqual(files);
	}, 60_000);

	test("the user's own check script is never touched, even with --force (#309)", async () => {
		const dir = await temp({
			"package.json": `${JSON.stringify({ scripts: { check: "tsc --noEmit" } }, null, "\t")}\n`,
		});
		expect((await init(dir, "--agent", "agents")).code).toBe(0);
		expect((await init(dir, "--agent", "agents", "--force")).code).toBe(0);
		const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
		expect(pkg.scripts.check).toBe("tsc --noEmit");
		expect(pkg.scripts["afora:check"]).toBe(
			"afora-codegen check && afora-codegen generate --check",
		);
	}, 60_000);

	test("a CLAUDE.md that links to a file inside the project is written through the link (#309)", async () => {
		const dir = await temp({ "AGENTS.md": "# Agents\n" });
		await symlink("AGENTS.md", join(dir, "CLAUDE.md"));
		const result = await init(dir, "--agent", "claude");
		expect(result.code).toBe(0);
		const target = await readFile(join(dir, "AGENTS.md"), "utf8");
		expect(target).toStartWith("# Agents\n\n<!-- afora:begin");
		expect((await lstat(join(dir, "CLAUDE.md"))).isSymbolicLink()).toBe(true);
		expect((await init(dir, "--agent", "claude")).output).toContain(
			"unchanged CLAUDE.md",
		);
		// A link in a directory inside the project to a file inside it, too.
		await mkdir(join(dir, "notes"));
		await symlink("../AGENTS.md", join(dir, "notes", "AGENTS.md"));
		const dangling = await temp();
		await symlink("missing.md", join(dangling, "AGENTS.md"));
		const missing = await init(dangling, "--agent", "agents");
		expect(missing.code).toBe(1);
		expect(missing.output).toContain("refused AGENTS.md");
	}, 60_000);

	test("a write that resolves outside the project is refused, and nothing is written (#309)", async () => {
		const outside = await temp({
			"outside.md": "outside\n",
			"mcp.json": "{}\n",
		});
		const linkedFile = await temp();
		await symlink(join(outside, "outside.md"), join(linkedFile, "CLAUDE.md"));
		const file = await init(linkedFile, "--agent", "claude");
		expect(file.code).toBe(1);
		expect(file.output).toContain("refused CLAUDE.md");
		expect(file.output).toContain("Nothing was written.");
		expect(await readFile(join(outside, "outside.md"), "utf8")).toBe(
			"outside\n",
		);
		expect((await readdir(linkedFile)).sort()).toEqual(["CLAUDE.md"]);

		// A directory that is a link out of the project.
		const linkedDir = await temp();
		await symlink(outside, join(linkedDir, ".cursor"));
		const dir = await init(linkedDir, "--agent", "cursor");
		expect(dir.code).toBe(1);
		expect(dir.output).toContain(
			"refused .cursor/mcp.json: resolves outside the project",
		);
		expect((await readdir(outside)).sort()).toEqual(["mcp.json", "outside.md"]);
		expect(await readFile(join(outside, "mcp.json"), "utf8")).toBe("{}\n");
		expect((await readdir(linkedDir)).sort()).toEqual([".cursor"]);

		// A relative link with `..`.
		const dotted = await temp();
		await symlink(
			`../${basename(outside)}/outside.md`,
			join(dotted, "AGENTS.md"),
		);
		const up = await init(dotted, "--agent", "agents");
		expect(up.code).toBe(1);
		expect(up.output).toContain("refused AGENTS.md");
		expect(await readFile(join(outside, "outside.md"), "utf8")).toBe(
			"outside\n",
		);
	}, 60_000);

	test("--dry-run writes nothing and prints each file (#309)", async () => {
		const dir = await temp({ "README.md": "hi\n" });
		const result = await init(dir, "--agent", "claude", "--dry-run");
		expect(result.code).toBe(0);
		expect(await tree(dir)).toEqual({ "README.md": "hi\n" });
		expect(result.output).toContain("would create .mcp.json:\n{");
		expect(result.output).toContain(
			"would create CLAUDE.md:\n<!-- afora:begin",
		);
		expect(result.output).toContain(
			'would create package.json:\n{\n\t"private": true',
		);
	}, 60_000);

	test("what was changed by hand is refused without --force, and --force replaces only what init owns (#309)", async () => {
		const dir = await temp({
			".mcp.json": JSON.stringify({
				mcpServers: {
					afora: { command: "npx", args: ["@afora/mcp"] },
					other: { command: "x" },
				},
			}),
			"CLAUDE.md":
				"Mine.\n<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->\nold\n<!-- afora:end -->\nAlso mine.\n",
			"package.json": JSON.stringify({
				name: "app",
				scripts: { check: "tsc", "afora:check": "tsc", test: "bun test" },
			}),
		});
		const before = await tree(dir);
		const refused = await init(dir, "--agent", "claude");
		expect(refused.code).toBe(1);
		expect(refused.output).toContain(
			'refused .mcp.json: mcpServers "afora" is already set',
		);
		expect(refused.output).toContain(
			'refused package.json: the script "afora:check" is already set',
		);
		expect(await tree(dir)).toEqual(before);

		const forced = await init(dir, "--agent", "claude", "--force");
		expect(forced.code).toBe(0);
		const files = await tree(dir);
		expect(JSON.parse(files[".mcp.json"] as string).mcpServers).toEqual({
			afora: SERVER,
			other: { command: "x" },
		});
		const instructions = files["CLAUDE.md"] as string;
		expect(instructions).toStartWith("Mine.\n<!-- afora:begin");
		expect(instructions).toEndWith("<!-- afora:end -->\nAlso mine.\n");
		expect(instructions).not.toContain("\nold\n");
		const pkg = JSON.parse(files["package.json"] as string);
		expect(pkg).toEqual({
			name: "app",
			scripts: {
				check: "tsc",
				"afora:check": "afora-codegen check && afora-codegen generate --check",
				test: "bun test",
			},
		});

		// Broken markers or a file that is not JSON are refused even with --force.
		await writeFile(join(dir, "CLAUDE.md"), "<!-- afora:end -->\n");
		await writeFile(join(dir, ".mcp.json"), "{ not json");
		const broken = await init(dir, "--agent", "claude", "--force");
		expect(broken.code).toBe(1);
		expect(broken.output).toContain("refused .mcp.json: is not valid JSON");
		expect(broken.output).toContain(
			"refused CLAUDE.md: has an afora:begin or afora:end marker",
		);
	}, 60_000);

	test("anything but no afora marker, or one pair in order, is refused, and nothing is written", async () => {
		const begin =
			"<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->";
		const end = "<!-- afora:end -->";
		for (const text of [
			`${begin}\nold\nMine.\n${begin}\nold\n${end}\n`,
			`${begin}\nold\n${end}\nMine.\n${end}\n`,
			`${begin}\nold\n${end}\nMine.\n${begin}\nold\n${end}\n`,
			`${end}\nMine.\n${begin}\n`,
			`${begin}\nold\nMine.\n`,
			`${begin}\nold\n<!-- afora:end (edited) -->\nMine.\n${end}\n`,
			`<!-- afora:begin -->\nMine.\n`,
			// A marker with text on its line, inside what would be replaced.
			`${begin}\nold\n${end} Mine.\nMine.\n${end}\n`,
			`${begin}\nold\nMine. ${begin}\nold\n${end}\n`,
			`${begin}\r\nold\r\nMine.\r\n  ${begin}\r\nold\r\n${end}\r\n`,
		]) {
			const dir = await temp({
				"AGENTS.md": text,
				"package.json": '{ "name": "app" }\n',
			});
			const before = await tree(dir);
			for (const force of [[], ["--force"]]) {
				const result = await init(dir, "--agent", "agents", ...force);
				expect({ text, code: result.code }).toEqual({ text, code: 1 });
				expect(result.output).toContain("refused AGENTS.md: ");
				expect(result.output).toContain("each alone on its line");
				expect(await tree(dir)).toEqual(before);
			}
		}
	}, 60_000);

	test("a marker named within a line is text: the one pair is replaced, and the rest stays", async () => {
		const begin =
			"<!-- afora:begin (written by afora-codegen init --agent; edit outside these lines) -->";
		const end = "<!-- afora:end -->";
		const above = `The block is between \`${begin}\` and \`${end}\`.\r\n\r\n`;
		const below = `\nKeep \`<!-- afora:begin ... -->\` and \`${end}\` as they are.\n`;
		const dir = await temp({
			"AGENTS.md": `${above}${begin}\r\nold\r\n${end}\r\n${below}`,
		});
		expect((await init(dir, "--agent", "agents")).code).toBe(0);
		const text = (await tree(dir))["AGENTS.md"] as string;
		expect(text).toStartWith(`${above}${begin}\n## afora`);
		expect(text).toEndWith(`${end}\n${below}`);
		expect(text).not.toContain("old");
		const again = await init(dir, "--agent", "agents");
		expect(again.output).toContain("unchanged AGENTS.md");
		expect((await tree(dir))["AGENTS.md"]).toBe(text);

		// With no pair, the block is added after the text.
		const named = await temp({ "AGENTS.md": above });
		expect((await init(named, "--agent", "agents")).code).toBe(0);
		expect((await tree(named))["AGENTS.md"]).toStartWith(above);
	}, 60_000);

	test("a file is replaced whole: a write that stops midway leaves the one that was there", async () => {
		const text = `${JSON.stringify({ name: "app", notes: "x".repeat(400_000) }, null, 2)}\n`;
		const dir = await temp({ "package.json": text });
		// The process may write no file above the limit.
		const stopped = await run(
			dir,
			"sh",
			"-c",
			`ulimit -f 200; bun ${JSON.stringify(CLI)} init --agent agents`,
		);
		expect(stopped.code).not.toBe(0);
		expect(await readFile(join(dir, "package.json"), "utf8")).toBe(text);
	}, 60_000);

	test("a replaced file keeps its mode, a link stays a link, and nothing is left beside them", async () => {
		const dir = await temp({
			"docs/agents.md": "Mine.\n",
			"package.json": '{ "name": "app" }\n',
		});
		await chmod(join(dir, "docs/agents.md"), 0o640);
		await chmod(join(dir, "package.json"), 0o600);
		await symlink("docs/agents.md", join(dir, "AGENTS.md"));
		expect((await init(dir, "--agent", "agents")).code).toBe(0);
		const mode = async (path: string) =>
			(await lstat(join(dir, path))).mode & 0o777;
		expect(await mode("docs/agents.md")).toBe(0o640);
		expect(await mode("package.json")).toBe(0o600);
		expect((await lstat(join(dir, "AGENTS.md"))).isSymbolicLink()).toBe(true);
		expect(await readFile(join(dir, "docs/agents.md"), "utf8")).toStartWith(
			"Mine.\n\n<!-- afora:begin",
		);
		expect((await readdir(dir)).sort()).toEqual([
			"AGENTS.md",
			"docs",
			"package.json",
		]);
		expect(await readdir(join(dir, "docs"))).toEqual(["agents.md"]);
	}, 60_000);

	test("the file beside is never more open than the one it replaces", async () => {
		const dir = await temp({
			"package.json": JSON.stringify({ notes: "x".repeat(16_000_000) }),
		});
		await chmod(join(dir, "package.json"), 0o600);
		const seen = new Set<number>();
		let running = true;
		const done = init(dir, "--agent", "agents").finally(() => {
			running = false;
		});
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

	test("a directory that takes no new file still has its files written, in place", async () => {
		// Root writes to any directory.
		if (process.getuid?.() === 0) return;
		const dir = await temp({
			"AGENTS.md": "Mine.\n",
			"package.json": '{ "name": "app" }\n',
		});
		await chmod(dir, 0o555);
		try {
			const result = await init(dir, "--agent", "agents");
			expect(result.code).toBe(0);
			const files = await tree(dir);
			expect(Object.keys(files).sort()).toEqual(["AGENTS.md", "package.json"]);
			expect(files["AGENTS.md"]).toStartWith("Mine.\n\n<!-- afora:begin");
			expect(files["package.json"]).toContain("afora:check");
		} finally {
			await chmod(dir, 0o755);
		}
	}, 60_000);

	test("a file that is read-only is not replaced", async () => {
		const dir = await temp({ "package.json": '{ "name": "app" }\n' });
		await chmod(join(dir, "package.json"), 0o444);
		// Root writes to any file.
		if (process.getuid?.() === 0) return;
		const result = await init(dir, "--agent", "agents");
		expect(result.code).not.toBe(0);
		expect(result.output).toContain("package.json: could not be written");
		expect(await readFile(join(dir, "package.json"), "utf8")).toBe(
			'{ "name": "app" }\n',
		);
	}, 60_000);

	test("generate --check, which afora:check runs, fails when the generated code drifted from the spec (#309)", async () => {
		const dir = await temp({
			"afora.json": JSON.stringify({
				version: 1,
				entities: { Note: { fields: { title: "text" } } },
			}),
		});
		const CODEGEN = (...args: string[]) => run(dir, "bun", CLI, ...args);
		const missing = await CODEGEN("generate", "--check");
		expect(missing.code).toBe(1);
		expect(missing.output).toContain("stale src/domain/entities.ts");
		expect(await Bun.file(join(dir, "src/domain/entities.ts")).exists()).toBe(
			false,
		);
		expect((await CODEGEN("generate")).code).toBe(0);
		const clean = await CODEGEN("generate", "--check");
		expect(clean.code).toBe(0);
		expect(clean.output).toContain("up to date");
		await writeFile(
			join(dir, "src/domain/entities.ts"),
			`${await readFile(join(dir, "src/domain/entities.ts"), "utf8")}// edited\n`,
		);
		const edited = await CODEGEN("generate", "--check");
		expect(edited.code).toBe(1);
		expect(edited.output).toContain("stale src/domain/entities.ts");
		expect(
			await readFile(join(dir, "src/domain/entities.ts"), "utf8"),
		).toEndWith("// edited\n");
	}, 60_000);

	test("an unknown or missing agent is a usage error (#309)", async () => {
		const dir = await temp();
		expect((await init(dir)).code).toBe(2);
		expect((await init(dir, "--agent", "vim")).code).toBe(2);
		expect(
			(await init(dir, "--agent", "claude", "--app", "src/app.ts")).code,
		).toBe(2);
		// What the script would quote badly is refused.
		expect(
			(await init(dir, "--agent", "claude", "--app", 'src/a"pp.ts#App')).code,
		).toBe(2);
		expect(await tree(dir)).toEqual({});
	}, 60_000);
});

describe("no install scripts (#309)", () => {
	test("no package.json of the repository declares postinstall, preinstall or install (#309)", async () => {
		const found: string[] = [];
		let read = 0;
		for await (const path of new Glob("**/package.json").scan({
			cwd: ROOT,
			dot: false,
		})) {
			if (path.includes("node_modules") || path.includes("/.tmp/")) continue;
			read++;
			const { scripts = {} } = JSON.parse(
				await readFile(join(ROOT, path), "utf8"),
			);
			for (const name of ["preinstall", "install", "postinstall"]) {
				if (name in scripts) found.push(`${path}: ${name}`);
			}
		}
		expect(read).toBeGreaterThan(10);
		expect(found).toEqual([]);
	});
});

describe("a write of init in place that fails", () => {
	const old = '{ "name": "app" }\n';
	const refused = (code: string) => Object.assign(new Error(code), { code });
	/** Applies a plan where `failing` is refused and a write over package.json stops midway, `times` times. */
	async function stopped(failing: "open" | "rename", times: number) {
		const dir = await realpath(await temp({ "package.json": old }));
		const target = join(dir, "package.json");
		const plan = await initPlan(dir, { agent: "agents" });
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
