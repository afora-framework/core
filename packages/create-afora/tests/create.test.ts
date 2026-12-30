import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Io } from "@afora/cli/ui";
import { pinOf } from "../../../scripts/release-channel";
import { filesUnder } from "../scripts/project";
import { checkTarget, copyTemplate, Refusal, templateFiles } from "../src/copy";
import {
	PACKAGE_MANAGERS,
	type PackageManager,
	packageManagerOf,
	type Spawn,
} from "../src/install";
import { nameProblem } from "../src/name";
import { run, USAGE } from "../src/run";
import { TEMPLATE_NAMES, TEMPLATES_DIR } from "../src/templates";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});
const temp = async () => {
	const dir = await mkdtemp(join(tmpdir(), "create-afora-test-"));
	dirs.push(dir);
	return dir;
};

/** An `Io` on `cwd`, plain unless `tty`: what it wrote is in `out` and `err`. */
function ioOf(
	cwd: string,
	options: {
		readonly env?: Record<string, string | undefined>;
		readonly tty?: "rich" | "color";
	} = {},
) {
	const written = { out: "", err: "" };
	const tty = options.tty !== undefined;
	const io: Io = {
		out: (text) => {
			written.out += text;
		},
		err: (text) => {
			written.err += text;
		},
		env: options.env ?? {},
		isTTY: tty,
		cwd,
		...(tty
			? {
					terminal: {
						stdin: { isTTY: options.tty === "rich" },
						stdout: { isTTY: true, columns: 80, write: () => true },
					},
					columns: 80,
					rows: 60,
				}
			: {}),
	};
	return { io, written };
}

/** A `Spawn` that records its calls and runs nothing. */
function recorder(code = 0) {
	const calls: { command: PackageManager; args: string[]; cwd: string }[] = [];
	const spawn: Spawn = async (command, args, { cwd }) => {
		calls.push({ command, args: [...args], cwd });
		return { code, output: code === 0 ? "" : "boom" };
	};
	return { calls, spawn };
}

const listing = (dir: string) => readdirSync(dir).sort();

describe("refusals", () => {
	test("a target directory that is not empty is refused with exit 1, listing what is there, and nothing is written (#320)", async () => {
		const cwd = await temp();
		mkdirSync(join(cwd, "app"));
		writeFileSync(join(cwd, "app", "notes.txt"), "mine");
		mkdirSync(join(cwd, "app", "src"));
		const { io, written } = ioOf(cwd);

		expect(await run(["app", "--template", "memory"], io)).toBe(1);
		expect(written.err).toContain("is not empty: it holds notes.txt, src.");
		expect(listing(join(cwd, "app"))).toEqual(["notes.txt", "src"]);
		expect(readdirSync(join(cwd, "app", "src"))).toEqual([]);
		expect(readFileSync(join(cwd, "app", "notes.txt"), "utf8")).toBe("mine");
	});

	test("a file at the target is refused with exit 1 (#320)", async () => {
		const cwd = await temp();
		writeFileSync(join(cwd, "app"), "a file");
		const { io, written } = ioOf(cwd);

		expect(await run(["app", "--yes"], io)).toBe(1);
		expect(written.err).toContain("exists and is not a directory");
		expect(readFileSync(join(cwd, "app"), "utf8")).toBe("a file");
	});

	test("a symbolic link at the target is refused with exit 1, even to an empty directory, and nothing is written through it (#320)", async () => {
		const cwd = await temp();
		const elsewhere = await temp();
		symlinkSync(elsewhere, join(cwd, "app"));
		const { io, written } = ioOf(cwd);

		expect(await run(["app", "--template", "memory"], io)).toBe(1);
		expect(written.err).toContain("is a symbolic link");
		expect(readdirSync(elsewhere)).toEqual([]);
		expect(lstatSync(join(cwd, "app")).isSymbolicLink()).toBe(true);
	});

	test("a dangling symbolic link at the target is refused with exit 1 (#320)", async () => {
		const cwd = await temp();
		const missing = join(await temp(), "nowhere");
		symlinkSync(missing, join(cwd, "app"));
		const { io } = ioOf(cwd);

		expect(await run(["app", "--yes"], io)).toBe(1);
		expect(existsSync(missing)).toBe(false);
	});

	test("a target holding a symbolic link is refused with exit 1, and the link is named (#320)", async () => {
		const cwd = await temp();
		const elsewhere = await temp();
		mkdirSync(join(cwd, "app"));
		symlinkSync(elsewhere, join(cwd, "app", "src"));
		const { io, written } = ioOf(cwd);

		expect(await run(["app", "--template", "drizzle"], io)).toBe(1);
		expect(written.err).toContain("src (symbolic link)");
		expect(readdirSync(elsewhere)).toEqual([]);
		expect(listing(join(cwd, "app"))).toEqual(["src"]);
	});

	test("a target changed into a symbolic link after the check gets nothing, and nothing is written through the link (#320)", async () => {
		const cwd = await temp();
		const elsewhere = await temp();
		const target = join(cwd, "app");
		mkdirSync(target);
		const exists = await checkTarget(target);
		// The empty target is swapped for a link between the check and the copy.
		rmdirSync(target);
		symlinkSync(elsewhere, target);

		await expect(
			copyTemplate(join(TEMPLATES_DIR, "memory"), target, {
				name: "app",
				exists,
			}),
		).rejects.toThrow();
		expect(readdirSync(elsewhere)).toEqual([]);
		expect(lstatSync(target).isSymbolicLink()).toBe(true);
		// The copy made beside the target is removed.
		expect(readdirSync(cwd)).toEqual(["app"]);
	});

	test("a target that gets files or a link inside it after the check is left as it is, and run exits 1 (#320)", async () => {
		const cwd = await temp();
		const elsewhere = await temp();
		const target = join(cwd, "app");
		mkdirSync(target);
		const exists = await checkTarget(target);
		symlinkSync(elsewhere, join(target, "src"));

		await expect(
			copyTemplate(join(TEMPLATES_DIR, "memory"), target, {
				name: "app",
				exists,
			}),
		).rejects.toThrow();
		expect(readdirSync(elsewhere)).toEqual([]);
		expect(readdirSync(target)).toEqual(["src"]);
		expect(readdirSync(cwd)).toEqual(["app"]);
	});

	test("a copy that fails partway leaves nothing behind: no target, no partial files (#320)", async () => {
		const cwd = await temp();
		const templates = await temp();
		const template = join(templates, "memory");
		mkdirSync(join(template, "src"), { recursive: true });
		writeFileSync(join(template, "a.txt"), "first");
		writeFileSync(join(template, "src", "b.txt"), "second");
		writeFileSync(join(template, "z.txt"), "unreadable");
		chmodSync(join(template, "z.txt"), 0o000);
		try {
			const { io, written } = ioOf(cwd);
			expect(
				await run(["app", "--template", "memory"], io, {
					templatesDir: templates,
				}),
			).toBe(1);
			expect(written.err).toContain("create-afora:");
			expect(readdirSync(cwd)).toEqual([]);

			// With an empty target that exists: it stays empty.
			mkdirSync(join(cwd, "app"));
			expect(
				await run(["app", "--template", "memory"], ioOf(cwd).io, {
					templatesDir: templates,
				}),
			).toBe(1);
			expect(readdirSync(cwd)).toEqual(["app"]);
			expect(readdirSync(join(cwd, "app"))).toEqual([]);
		} finally {
			chmodSync(join(template, "z.txt"), 0o644);
		}
	});

	test("a project made into an existing empty directory or a new one has the usual mode, not that of mkdtemp", async () => {
		const cwd = await temp();
		expect(await run(["app", "--yes"], ioOf(cwd).io)).toBe(0);
		const mode = lstatSync(join(cwd, "app")).mode & 0o777;
		expect(mode).toBe(0o777 & ~process.umask());
	});

	test.each([
		["My-App", "lowercase"],
		["../app", "path separator"],
		["app/x", "path separator"],
		["a\\b", "path separator"],
		["@scope/app", "path separator"],
		[".app", "start with"],
		["_app", "start with"],
		["my app", "may hold only"],
		["café", "may hold only"],
		["app\u001b[2J", "may hold only"],
		["http", "built into Node"],
		["child_process", "built into Node"],
		["a~b", "may hold only"],
		["node_modules", "reserves"],
		[".", "start with"],
		["..", "start with"],
		["a".repeat(215), "214"],
	])(
		"an invalid name %p is refused with exit 1 and nothing is written (#320)",
		async (name, why) => {
			const cwd = await temp();
			const { io, written } = ioOf(cwd);

			expect(await run([name, "--template", "memory"], io)).toBe(1);
			expect(written.err).toContain("is not a valid name");
			expect(nameProblem(name)).toContain(
				why === "lowercase" ? "lowercase" : why,
			);
			expect(readdirSync(cwd)).toEqual([]);
			// The name is printed with its control characters escaped.
			expect(written.err).not.toContain("\u001b");
		},
	);

	test("valid names are taken, the same on Bun and Node (#320)", () => {
		for (const name of [
			"app",
			"my-app",
			"app.v2",
			"a_b.c",
			// Built into Bun, not into Node: the answer is the same on both.
			"bun",
			"ws",
			"undici",
			"2026-app",
			"a".repeat(214),
		])
			expect(nameProblem(name)).toBeUndefined();
	});
});

describe("prompts and modes", () => {
	test("without a TTY and without --template it exits 2 with the usage, and writes nothing (#320)", async () => {
		const cwd = await temp();
		const plain = ioOf(cwd);
		expect(await run(["app"], plain.io)).toBe(2);
		expect(plain.written.err).toContain("No terminal to ask in");
		expect(plain.written.err).toContain(USAGE);

		// A terminal whose input is not one cannot be asked either.
		const color = ioOf(cwd, { tty: "color", env: { TERM: "xterm-256color" } });
		expect(await run(["app", "--no-motion"], color.io)).toBe(2);
		expect(readdirSync(cwd)).toEqual([]);
	});

	test("--yes --template drizzle runs with no prompt, in a terminal too (#320)", async () => {
		const cwd = await temp();
		const { io, written } = ioOf(cwd, {
			tty: "rich",
			env: { TERM: "xterm-256color" },
		});

		expect(
			await run(["app", "--yes", "--template", "drizzle", "--no-motion"], io),
		).toBe(0);
		expect(written.out).toContain("Next steps");
		expect(existsSync(join(cwd, "app", "drizzle.config.ts"))).toBe(true);
	});

	test("--yes alone takes the template memory without a TTY (#320)", async () => {
		const cwd = await temp();
		const { io, written } = ioOf(cwd);

		expect(await run(["app", "--yes"], io)).toBe(0);
		expect(written.out).toStartWith("Created app from the template memory:");
		expect(written.err).toBe("");
	});

	test("asks for the database of the template drizzle, and takes sqlite without asking (#681)", async () => {
		const cwd = await temp();
		const rich = { tty: "rich", env: { TERM: "xterm-256color" } } as const;
		// The select asks: with no key to read, it is cancelled or waits, so the
		// ways that do not ask are what is run here.
		expect(
			await run(
				["a", "--yes", "--template", "drizzle", "--no-motion"],
				ioOf(cwd, rich).io,
			),
		).toBe(0);
		expect(
			await run(["b", "--template", "drizzle", "--plain"], ioOf(cwd).io),
		).toBe(0);
		for (const name of ["a", "b"])
			expect(
				readFileSync(join(cwd, name, "drizzle.config.ts"), "utf8"),
			).toContain('dialect: "sqlite"');
		expect(USAGE).toContain("--database sqlite|mysql");
	});

	test("--database mysql writes the overlay over the template (#681)", async () => {
		const cwd = await temp();
		const { io, written } = ioOf(cwd);

		expect(
			await run(["app", "--template", "drizzle", "--database", "mysql"], io),
		).toBe(0);
		const read = (file: string) => readFileSync(join(cwd, "app", file), "utf8");
		expect(read("drizzle.config.ts")).toContain('dialect: "mysql"');
		expect(read("src/domain/schema.ts")).toContain('dialect: "mysql"');
		expect(read("drizzle/0000_init.sql")).toContain("`");
		const manifest = JSON.parse(read("package.json"));
		expect(manifest.name).toBe("app");
		expect(manifest.dependencies.mysql2).toBeDefined();
		// What the database does not change is that of the template.
		expect(read("src/server.ts")).toBe(
			readFileSync(join(TEMPLATES_DIR, "drizzle/src/server.ts"), "utf8"),
		);
		expect(written.out).toContain("bun run db:migrate");
	});

	test.each([
		[["--template", "memory", "--database", "mysql"]],
		[["--yes", "--database", "mysql"]],
		[["--template", "drizzle", "--database", "oracle"]],
	])(
		"--database %j is refused without drizzle or when unknown, and writes nothing (#681)",
		async (flags) => {
			const cwd = await temp();
			const { io, written } = ioOf(cwd);

			expect(await run(["app", ...flags], io)).toBe(2);
			expect(written.err).toContain("--database");
			expect(readdirSync(cwd)).toEqual([]);
		},
	);

	test("plain output: the files written and the next steps, in English, with no escape codes", async () => {
		const cwd = await temp();
		const { io, written } = ioOf(cwd, {
			env: { npm_config_user_agent: "npm/11.4.2 node/v22.17.0 linux x64" },
		});

		expect(await run(["app", "-t", "dynamodb"], io)).toBe(0);
		expect(written.out).toBe(
			[
				`Created app from the template dynamodb: ${(await templateFiles(join(TEMPLATES_DIR, "dynamodb"))).length} files in ${join(cwd, "app")}.`,
				"Next steps:",
				"  cd app",
				"  npm install",
				"  docker run -d -p 127.0.0.1:8000:8000 amazon/dynamodb-local",
				"  npm run db:create",
				"  npm run test",
				"  npm run start",
				"",
			].join("\n"),
		);
	});

	test("an empty directory at the target is used", async () => {
		const cwd = await temp();
		mkdirSync(join(cwd, "app"));
		expect(await run(["app", "--yes"], ioOf(cwd).io)).toBe(0);
		expect(existsSync(join(cwd, "app", "afora.json"))).toBe(true);
	});

	test("a misuse exits 2 with the usage: no name, two names, an unknown template or flag, a bad --lang", async () => {
		const cwd = await temp();
		for (const [argv, text] of [
			[[], "Give the name of the project"],
			[["a", "b", "--yes"], "One name only"],
			[["app", "--template", "memroy"], 'did you mean "memory"'],
			[["app", "--force"], "--force"],
			[["app", "--yes", "--lang", "fr"], "--lang takes en or pt"],
		] as const) {
			const { io, written } = ioOf(cwd);
			expect(await run(argv, io)).toBe(2);
			expect(written.err).toContain(text);
			expect(written.err).toContain(USAGE);
		}
		expect(readdirSync(cwd)).toEqual([]);
	});

	test("--help and --version exit 0", async () => {
		const cwd = await temp();
		const help = ioOf(cwd);
		expect(await run(["--help"], help.io)).toBe(0);
		expect(help.written.out).toBe(USAGE);
		const version = ioOf(cwd);
		expect(await run(["-v"], version.io)).toBe(0);
		const own = JSON.parse(
			readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
		);
		expect(version.written.out).toBe(`create-afora ${own.version}\n`);
	});
});

describe("--install", () => {
	test("--install runs only the package manager that invoked it, from npm_config_user_agent, once, in the project (#320)", async () => {
		for (const pm of PACKAGE_MANAGERS) {
			const cwd = await temp();
			const { calls, spawn } = recorder();
			const { io, written } = ioOf(cwd, {
				env: {
					npm_config_user_agent: `${pm}/9.9.9 npm/? node/v22.12.0 linux x64`,
				},
			});

			expect(await run(["app", "--yes", "--install"], io, { spawn })).toBe(0);
			expect(calls).toEqual([
				{ command: pm, args: ["install"], cwd: join(cwd, "app") },
			]);
			expect(written.out).not.toContain(`${pm} install`);
			expect(written.out).toContain(`${pm} run test`);
		}
	});

	test("--install with no known package manager in npm_config_user_agent runs nothing, writes nothing and exits 1 (#320)", async () => {
		for (const agent of [
			undefined,
			"",
			"deno/2.0.0",
			"bunx/1.0.0",
			"npm",
			"/npm/10",
			"sh -c 'rm -rf /'/1.0",
		]) {
			const cwd = await temp();
			const { calls, spawn } = recorder();
			const { io, written } = ioOf(cwd, {
				env: { npm_config_user_agent: agent },
			});

			expect(await run(["app", "--yes", "--install"], io, { spawn })).toBe(1);
			expect(calls).toEqual([]);
			expect(written.err).toContain("--install runs the package manager");
			expect(readdirSync(cwd)).toEqual([]);
		}
	});

	test("without --install no command is run (#320)", async () => {
		const cwd = await temp();
		const { calls, spawn } = recorder();
		const { io } = ioOf(cwd, {
			env: { npm_config_user_agent: "bun/1.4.4 npm/? node/v24.3.0" },
		});

		expect(await run(["app", "--yes"], io, { spawn })).toBe(0);
		expect(calls).toEqual([]);
	});

	test("an install that fails exits 1, with its output, and leaves the project", async () => {
		const cwd = await temp();
		const { spawn } = recorder(1);
		const { io, written } = ioOf(cwd, {
			env: { npm_config_user_agent: "pnpm/9.0.0 npm/? node/v22.0.0" },
		});

		expect(await run(["app", "--yes", "--install"], io, { spawn })).toBe(1);
		expect(written.err).toContain("pnpm install exited with 1");
		expect(written.out).toContain("pnpm install");
		expect(existsSync(join(cwd, "app", "package.json"))).toBe(true);
	});

	test("packageManagerOf reads the first word of the user agent", () => {
		expect(packageManagerOf("bun/1.4.4 npm/? node/v24.3.0 darwin arm64")).toBe(
			"bun",
		);
		expect(
			packageManagerOf("npm/11.4.2 node/v22.17.0 linux x64 workspaces/false"),
		).toBe("npm");
		expect(
			packageManagerOf("pnpm/9.12.0 npm/? node/v22.12.0 darwin arm64"),
		).toBe("pnpm");
		expect(
			packageManagerOf("yarn/1.22.22 npm/? node/v22.12.0 darwin arm64"),
		).toBe("yarn");
		expect(packageManagerOf("Bun/1.0")).toBeUndefined();
		expect(packageManagerOf(undefined)).toBeUndefined();
	});
});

describe("the templates", () => {
	test.each(TEMPLATE_NAMES)(
		"%s is copied file for file, .gitignore renamed and the name set",
		async (template) => {
			const cwd = await temp();
			expect(await run(["my-app", "--template", template], ioOf(cwd).io)).toBe(
				0,
			);
			const dir = join(cwd, "my-app");
			const mapped = await templateFiles(join(TEMPLATES_DIR, template));
			const expected = mapped.map((file) => file.to).sort();

			expect(await filesUnder(dir)).toEqual(expected);
			expect(expected).toContain(".gitignore");
			expect(expected).not.toContain("_gitignore");
			const manifest = JSON.parse(
				readFileSync(join(dir, "package.json"), "utf8"),
			);
			expect(manifest.name).toBe("my-app");
			expect(expected).toContain(".yarnrc.yml");
			for (const file of mapped) {
				if (file.to === "package.json") continue;
				expect(readFileSync(join(dir, file.to)), file.to).toEqual(
					readFileSync(join(TEMPLATES_DIR, template, file.from)),
				);
			}
		},
	);

	test.each(TEMPLATE_NAMES)(
		"%s works with yarn 2+, pnpm and its $schema: .yarnrc.yml with node-modules, @afora/codegen listed (#320)",
		async (template) => {
			const cwd = await temp();
			expect(await run(["app", "--template", template], ioOf(cwd).io)).toBe(0);
			const dir = join(cwd, "app");
			expect(readFileSync(join(dir, ".yarnrc.yml"), "utf8")).toMatch(
				/^nodeLinker: node-modules$/m,
			);
			expect(existsSync(join(dir, "_yarnrc.yml"))).toBe(false);
			// The $schema of afora.json is in @afora/codegen: with an isolated linker
			// (pnpm) it is in node_modules only as a direct dependency.
			const manifest = JSON.parse(
				readFileSync(join(dir, "package.json"), "utf8"),
			);
			expect(manifest.devDependencies["@afora/codegen"]).toBe(
				manifest.devDependencies["@afora/cli"],
			);
			if (template === "drizzle") {
				const workspace = readFileSync(
					join(dir, "pnpm-workspace.yaml"),
					"utf8",
				);
				expect(workspace).toMatch(/^allowBuilds:\n {2}esbuild: true$/m);
				expect(workspace).toMatch(/^onlyBuiltDependencies:\n {2}- esbuild$/m);
			}
		},
	);

	test.each(TEMPLATE_NAMES)(
		"%s holds what every template holds",
		async (template) => {
			const files = (await templateFiles(join(TEMPLATES_DIR, template))).map(
				(file) => file.to,
			);
			for (const file of [
				"afora.json",
				"package.json",
				"tsconfig.json",
				"README.md",
				".gitignore",
				"src/server.ts",
				"src/domain/application.ts",
				"tests/accounts.test.ts",
			])
				expect(files, template).toContain(file);
			const dir = join(TEMPLATES_DIR, template);
			const spec = JSON.parse(readFileSync(join(dir, "afora.json"), "utf8"));
			expect(spec.$schema).toBe(
				"./node_modules/@afora/codegen/afora.schema.json",
			);
			const manifest = JSON.parse(
				readFileSync(join(dir, "package.json"), "utf8"),
			);
			expect(manifest.scripts).toMatchObject({
				check: "afora check && afora generate --check",
				generate: "afora generate",
				test: "bun test",
			});
			// No catalog flag: the catalogs come from the "afora" fields (#318).
			for (const script of Object.values<string>(manifest.scripts))
				expect(script).not.toMatch(/--(providers|stages|policies|services)\b/);
		},
	);

	test.each([...TEMPLATE_NAMES, "drizzle-mysql"])(
		"the @afora/* versions of %s are those of the release (#320)",
		(template) => {
			const own = JSON.parse(
				readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
			);
			const manifest = JSON.parse(
				readFileSync(join(TEMPLATES_DIR, template, "package.json"), "utf8"),
			);
			const afora = Object.entries({
				...manifest.dependencies,
				...manifest.devDependencies,
			}).filter(([name]) => name.startsWith("@afora/"));
			expect(afora.length).toBeGreaterThanOrEqual(3);
			for (const [name, range] of afora)
				expect(range, `${template}: ${name}`).toBe(pinOf(own.version));
		},
	);

	test("checkTarget gives whether the directory exists, and a Refusal otherwise", async () => {
		const cwd = await temp();
		expect(await checkTarget(join(cwd, "new"))).toBe(false);
		mkdirSync(join(cwd, "empty"));
		expect(await checkTarget(join(cwd, "empty"))).toBe(true);
		writeFileSync(join(cwd, "empty", "x"), "");
		await expect(checkTarget(join(cwd, "empty"))).rejects.toBeInstanceOf(
			Refusal,
		);
	});
});
