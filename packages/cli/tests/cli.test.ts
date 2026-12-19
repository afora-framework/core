import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blogSpec, ticketSalesSpec } from "../../codegen/tests/fixtures";
import { type Io, parse, run, satisfies, versionReport } from "../src";

const AFORA = resolve(import.meta.dir, "../src/bin.ts");
const CODEGEN = resolve(import.meta.dir, "../../codegen/src/cli.ts");
const MCP = resolve(import.meta.dir, "../../mcp/src/bin.ts");
const CORE = JSON.stringify(resolve(import.meta.dir, "../../../src/index.ts"));

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-cli-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Runs a command in `cwd`; gives its standard output, standard error and exit code. */
async function exec(cwd: string, ...command: string[]) {
	const proc = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, stdout, stderr };
}

/** An `Io` that keeps what is written. */
function memoryIo(
	cwd = process.cwd(),
): Io & { stdout: string; stderr: string } {
	const io = {
		stdout: "",
		stderr: "",
		out: (text: string) => {
			io.stdout += text;
		},
		err: (text: string) => {
			io.stderr += text;
		},
		env: {},
		isTTY: false,
		cwd,
	};
	return io;
}

/** An application with one entity, for extract and schema. */
const APP = (entity: string) =>
	`import { applicationOf, blueprintOf, entityOf } from ${CORE};
class Entry extends entityOf(${entity}) {}
export const App = applicationOf({ name: "cms", entities: { Entry } });
`;
const V1 = `blueprintOf((ctx) => ({ title: ctx.text })), { name: "Entry" }`;
const V2 = `blueprintOf((ctx) => ({ title: ctx.text, note: ctx.optionalOf(ctx.text) })), { name: "Entry" }`;

describe("afora runs the commands of afora-codegen (#319)", () => {
	test("check, generate, extract and schema give the same stdout, stderr and exit code as afora-codegen, naming afora (#319)", async () => {
		// Two copies of one project: afora runs in one, afora-codegen in the other.
		const base = await temp();
		await writeFile(join(base, "afora.json"), json(blogSpec));
		await writeFile(
			join(base, "bad.json"),
			json({ version: 1, entities: { X: { fields: { a: "nope" } } } }),
		);
		await writeFile(join(base, "app.ts"), APP(V1));
		const a = await temp();
		const b = await temp();
		await cp(base, a, { recursive: true });
		await cp(base, b, { recursive: true });

		const steps: { args: string[]; before?: (dir: string) => Promise<void> }[] =
			[
				{ args: ["check"] },
				{ args: ["check", "bad.json"] },
				{ args: ["check", "missing.json"] },
				{ args: ["generate", "--check"] },
				{ args: ["generate"] },
				{ args: ["generate"] },
				{ args: ["generate", "--check"] },
				{ args: ["generate", "--out", "other/place"] },
				{ args: ["extract", "app.ts#App"] },
				{ args: ["extract", "app.ts#App", "--output-dir", "lib"] },
				{ args: ["extract", "app.ts#Nope"] },
				{ args: ["schema", "check", "app.ts#App"] },
				{ args: ["schema", "lock", "app.ts#App"] },
				{ args: ["schema", "check", "app.ts#App"] },
				{
					args: ["schema", "check", "app.ts#App"],
					before: (dir) => writeFile(join(dir, "app.ts"), APP(V2)),
				},
				{ args: ["schema", "lock", "app.ts#App", "--out", "other.lock.json"] },
				{ args: ["diagram"] },
				{ args: ["validators", "--out", "web/validators"] },
			];
		const normal = (text: string, dir: string) =>
			text
				.split(dir)
				.join("<dir>")
				.split(dir.replace("/private", ""))
				.join("<dir>");
		for (const step of steps) {
			await step.before?.(a);
			await step.before?.(b);
			const afora = await exec(a, "bun", AFORA, ...step.args);
			const codegen = await exec(b, "bun", CODEGEN, ...step.args);
			const label = step.args.join(" ");
			expect({
				label,
				...afora,
				stdout: normal(afora.stdout, a),
				stderr: normal(afora.stderr, a),
			}).toEqual({
				label,
				...codegen,
				// The hints name the command typed: afora, or afora-codegen.
				stdout: normal(codegen.stdout, b).split("afora-codegen").join("afora"),
				stderr: normal(codegen.stderr, b).split("afora-codegen").join("afora"),
			});
		}
	}, 60_000);

	test("afora mcp answers tools/list on stdio with the tools of afora-mcp (#319)", async () => {
		const dir = await temp();
		const toolsOf = async (...command: string[]) => {
			const proc = Bun.spawn(command, {
				cwd: dir,
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			});
			const send = (message: unknown) =>
				proc.stdin.write(`${JSON.stringify(message)}\n`);
			send({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					capabilities: {},
					clientInfo: { name: "test", version: "1.0.0" },
				},
			});
			send({ jsonrpc: "2.0", method: "notifications/initialized" });
			send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
			await proc.stdin.flush();
			const reader = proc.stdout.getReader();
			let buffer = "";
			let tools: unknown;
			while (tools === undefined) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += new TextDecoder().decode(value);
				for (const line of buffer.split("\n").slice(0, -1)) {
					const message = JSON.parse(line);
					if (message.id === 2) tools = message.result.tools;
				}
				buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
			}
			proc.kill();
			await proc.exited;
			return tools as { name: string }[];
		};
		const viaAfora = await toolsOf("bun", AFORA, "mcp", "--project", dir);
		const viaMcp = await toolsOf("bun", MCP, "--project", dir);
		expect(viaAfora.map((tool) => tool.name)).toContain("afora_catalog");
		expect(viaAfora).toEqual(viaMcp);
	}, 30_000);

	test("afora-codegen and afora-mcp keep working, and their usage names the afora equivalent (#319)", async () => {
		const dir = await temp();
		const codegen = await exec(dir, "bun", CODEGEN, "--help");
		expect(codegen.code).toBe(0);
		expect(codegen.stderr).toContain("afora <command>");
		expect(codegen.stderr).toContain("afora-codegen check [afora.json]");
		const mcp = await exec(dir, "bun", MCP, "--help");
		expect(mcp.code).toBe(0);
		expect(mcp.stderr).toContain("afora mcp");
	});

	test("afora mcp without @afora/mcp installed exits 1 with the command to install it (#319)", async () => {
		const io = memoryIo();
		const code = await run(["mcp"], io, async (owner) => {
			if (owner === "mcp") {
				throw Object.assign(
					new Error("Cannot find package '@afora/mcp' imported from /x/run.js"),
					{ code: "ERR_MODULE_NOT_FOUND" },
				);
			}
			return import("@afora/codegen/cli");
		});
		expect(code).toBe(1);
		expect(io.stderr).toContain("afora mcp needs @afora/mcp");
		expect(io.stderr).toMatch(/bun add -d @afora\/mcp@\S+/);
		expect(io.stdout).toBe("");
	});

	test("afora check prints the warnings of the spec and exits 0, as text and in --json (#425)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), json(ticketSalesSpec));
		const plain = await exec(dir, "bun", AFORA, "check", "--plain");
		expect(plain.code).toBe(0);
		expect(plain.stderr).toContain(
			"warning commands.Sales.useCases.buy: [read_then_write_without_transaction]",
		);
		const document = await exec(dir, "bun", AFORA, "check", "--json");
		expect(document.code).toBe(0);
		const parsed = JSON.parse(document.stdout);
		expect(parsed.ok).toBe(true);
		expect(parsed.valid).toBe(true);
		expect(parsed.issues).toEqual([]);
		expect(
			parsed.warnings.map(
				(warning: { code: string; path: string[] }) =>
					`${warning.code}@${warning.path.join(".")}`,
			),
		).toEqual([
			"read_then_write_without_transaction@commands.Sales.useCases.buy",
		]);
		const clean = await temp();
		await writeFile(join(clean, "afora.json"), json(blogSpec));
		const none = JSON.parse(
			(await exec(clean, "bun", AFORA, "check", "--json")).stdout,
		);
		expect(none.warnings).toEqual([]);
	});

	test("the hints of a command name afora, not afora-codegen, which an isolated install lacks (#319)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), json(blogSpec));
		await writeFile(join(dir, "app.ts"), APP(V1));
		const stale = await exec(dir, "bun", AFORA, "generate", "--check");
		expect(stale.code).toBe(1);
		expect(stale.stderr).toContain("; run afora generate.");
		expect(stale.stderr).not.toContain("afora-codegen");
		const noLock = await exec(
			dir,
			"bun",
			AFORA,
			"schema",
			"check",
			"app.ts#App",
		);
		expect(noLock.stderr).toContain("write it with afora schema lock.");
		const misuse = await exec(dir, "bun", AFORA, "extract", "app.ts");
		expect(misuse.code).toBe(2);
		expect(misuse.stderr).toContain("afora extract <file.ts>#App");
		expect(misuse.stderr).not.toContain("afora-codegen");
	});

	test("afora init writes an afora:check script and instructions that run afora (#319)", async () => {
		const listed = await temp();
		await writeFile(
			join(listed, "package.json"),
			json({ name: "app", devDependencies: { "@afora/cli": "*" } }),
		);
		// A script an earlier init wrote with afora-codegen is rewritten without --force.
		const old = JSON.parse(await Bun.file(join(listed, "package.json")).text());
		old.scripts = {
			"afora:check": "afora-codegen check && afora-codegen generate --check",
		};
		await writeFile(join(listed, "package.json"), json(old));
		for (const bin of [AFORA, CODEGEN]) {
			const result = await exec(
				listed,
				"bun",
				bin,
				"init",
				"--agent",
				"claude",
				...(bin === AFORA ? ["--no-install"] : []),
			);
			expect(result.code).toBe(0);
			const pkg = JSON.parse(
				await Bun.file(join(listed, "package.json")).text(),
			);
			// The project lists @afora/cli: afora, whichever binary ran init.
			expect(pkg.scripts["afora:check"]).toBe(
				"afora check && afora generate --check",
			);
			const claude = await Bun.file(join(listed, "CLAUDE.md")).text();
			expect(claude).toContain("`afora:check`");
			expect(claude).not.toContain("afora-codegen check");
		}

		const bare = await temp();
		await exec(bare, "bun", CODEGEN, "init", "--agent", "agents");
		expect(
			JSON.parse(await Bun.file(join(bare, "package.json")).text()).scripts[
				"afora:check"
			],
		).toBe("afora-codegen check && afora-codegen generate --check");
		const viaAfora = await temp();
		await exec(
			viaAfora,
			"bun",
			AFORA,
			"init",
			"--agent",
			"agents",
			"--app",
			"src/app.ts#App",
			"--no-install",
		);
		expect(
			JSON.parse(await Bun.file(join(viaAfora, "package.json")).text()).scripts[
				"afora:check"
			],
		).toBe(
			'afora check && afora generate --check && afora schema check "src/app.ts#App"',
		);
	});

	test("a missing peer of @afora/codegen is named, not taken for @afora/codegen (#319)", async () => {
		for (const [specifier, name, install] of [
			["typebox", "typebox", "bun add typebox@^1"],
			["@afora/core/adapters", "@afora/core", "bun add @afora/core@"],
		] as const) {
			const io = memoryIo();
			const code = await run(["check"], io, async () => {
				throw Object.assign(
					new Error(
						`Cannot find package '${specifier}' imported from /p/node_modules/@afora/codegen/dist/main.js`,
					),
					{ code: "ERR_MODULE_NOT_FOUND" },
				);
			});
			expect(code).toBe(1);
			expect(io.stderr).toContain(
				`afora check needs ${name}, which @afora/codegen imports and is missing or too old`,
			);
			expect(io.stderr).toContain(install);
			expect(io.stderr).not.toContain("-d @afora/codegen");
		}
		const old = memoryIo();
		await run(["check"], old, async () => {
			throw Object.assign(
				new Error(
					"Package subpath './cli' is not defined by \"exports\" in /p/node_modules/@afora/codegen/package.json",
				),
				{ code: "ERR_PACKAGE_PATH_NOT_EXPORTED" },
			);
		});
		expect(old.stderr).toContain(
			"needs a newer @afora/codegen: the one installed has no ./cli entry",
		);
		expect(old.stderr).toMatch(/bun add -d @afora\/codegen@\S+/);
	});

	test("a subpath a dependency of @afora/codegen does not export blames that dependency, on Node and on Bun (#319)", async () => {
		const fail = (error: Error) => async () => {
			throw error;
		};
		// Node: the manifest of the package without the subpath, then the importer.
		for (const root of ["/p", "/p/node_modules/.bun/@afora+core@27.0.0"]) {
			const node = memoryIo();
			const code = await run(
				["check"],
				node,
				fail(
					Object.assign(
						new Error(
							`Package subpath './adapters' is not defined by "exports" in ${root}/node_modules/@afora/core/package.json imported from /p/node_modules/@afora/codegen/dist/main.js`,
						),
						{ code: "ERR_PACKAGE_PATH_NOT_EXPORTED" },
					),
				),
			);
			expect(code).toBe(1);
			expect(node.stderr).toContain(
				"afora check needs a newer @afora/core: the one installed is too old for @afora/codegen.",
			);
			expect(node.stderr).toMatch(/bun add @afora\/core@\S+/);
			expect(node.stderr).not.toContain("@afora/codegen@");
			expect(node.stderr).not.toContain("./cli entry");
		}
		const plain = memoryIo();
		await run(
			["check"],
			plain,
			fail(
				Object.assign(
					new Error(
						"Package subpath './x' is not defined by \"exports\" in /p/node_modules/typebox/package.json imported from /p/node_modules/@afora/codegen/dist/main.js",
					),
					{ code: "ERR_PACKAGE_PATH_NOT_EXPORTED" },
				),
			),
		);
		expect(plain.stderr).toContain(
			"needs a newer typebox: the one installed is too old for @afora/codegen",
		);
		expect(plain.stderr).toContain("bun add typebox@^1");
		// Bun says the package cannot be found, whether it is missing or older.
		const bun = memoryIo();
		await run(
			["check"],
			bun,
			fail(
				Object.assign(
					new Error(
						"Cannot find package '@afora/core' from '/p/node_modules/@afora/codegen/dist/main.js'",
					),
					{ code: "ERR_MODULE_NOT_FOUND" },
				),
			),
		);
		expect(bun.stderr).toContain(
			"afora check needs @afora/core, which @afora/codegen imports and is missing or too old.",
		);
		expect(bun.stderr).toMatch(/bun add @afora\/core@\S+/);
		expect(bun.stderr).not.toContain("-d @afora/codegen");
	});

	test("another error of a package is not taken for a missing one (#319)", async () => {
		await expect(
			run(["check"], memoryIo(), async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
	});
});

describe("afora parses its arguments once (#319)", () => {
	test("an unknown command and an unknown flag exit 2 with the usage on stderr (#319)", async () => {
		const dir = await temp();
		for (const args of [
			["frobnicate"],
			["check", "--bogus"],
			["generate", "--providers"],
			["mcp", "--nope"],
			["--nope"],
			["check", "a.json", "b.json"],
			["extract"],
			["schema", "unlock", "app.ts#App"],
			["schema", "check", "app.ts#App", "--force"],
			["client", "afora.json"],
		]) {
			const result = await exec(dir, "bun", AFORA, ...args);
			expect({ args, code: result.code }).toEqual({ args, code: 2 });
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("Usage:");
		}
	});

	test("--help exits 0 with the usage, and <command> --help with its own (#319)", async () => {
		const dir = await temp();
		for (const args of [[], ["--help"], ["-h"], ["help"]]) {
			const result = await exec(dir, "bun", AFORA, ...args);
			expect(result.code).toBe(0);
			expect(result.stdout).toContain("afora check [afora.json]");
			expect(result.stdout).toContain("afora mcp [--project dir]");
		}
		const one = await exec(dir, "bun", AFORA, "generate", "--help");
		expect(one.code).toBe(0);
		expect(one.stdout).toContain("afora generate [afora.json]");
		expect(one.stdout).not.toContain("afora check");
		expect((await exec(dir, "bun", AFORA, "help", "schema")).stdout).toContain(
			"afora schema check",
		);
	});

	test("each command is handed over as <command> <arguments> <flags>, in the order written (#319)", () => {
		expect(
			parse([
				"diagram",
				"--import",
				"a=./a.ts#a",
				"afora.json",
				"--view=events",
				"--import",
				"b=./b.ts#b",
				"--no-discover",
			]),
		).toMatchObject({
			kind: "run",
			forward: [
				"diagram",
				"afora.json",
				"--import",
				"a=./a.ts#a",
				"--view",
				"events",
				"--import",
				"b=./b.ts#b",
				"--no-discover",
			],
		});
		expect(parse(["mcp", "--project", "x", "--stages", "s.ts"])).toMatchObject({
			kind: "run",
			command: { owner: "mcp" },
			forward: ["--project", "x", "--stages", "s.ts"],
		});
	});

	test("the catalog flags are the same under check, generate and mcp (#319)", () => {
		for (const command of [
			"check",
			"generate",
			"mcp",
			"validators",
			"client",
			"diagram",
		]) {
			const parsed = parse([
				command,
				...(command === "client" ? ["--from", "afora.json"] : []),
				"--providers",
				"p.ts",
				"--stages",
				"s.ts",
				"--policies",
				"q.ts",
				"--services",
				"v.ts",
				"--no-discover",
			]);
			expect({ command, kind: parsed.kind }).toEqual({ command, kind: "run" });
		}
	});
});

describe("afora --version (#319)", () => {
	test("names the versions of cli, codegen and mcp and the @afora/core the project resolves (#319)", async () => {
		const dir = await temp();
		const result = await exec(dir, "bun", AFORA, "--version");
		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(
			/^@afora\/cli \S+\n@afora\/codegen \S+\n@afora\/mcp \S+\n@afora\/core \S+ /,
		);
	});

	test("warns when the resolved @afora/core is outside the peer range (#319)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "package.json"), json({ name: "app" }));
		const core = join(dir, "node_modules/@afora/core");
		await Bun.write(
			join(core, "package.json"),
			json({ name: "@afora/core", version: "26.9.0" }),
		);
		const old = versionReport(dir);
		expect(old.lines).toContain(
			"@afora/core 26.9.0 (as the project resolves it)",
		);
		expect(old.warning).toContain("@afora/core 26.9.0 is outside the range");

		const io = memoryIo(dir);
		expect(await run(["--version"], io)).toBe(0);
		expect(io.stderr).toStartWith("warning: @afora/core 26.9.0 is outside");

		const own = JSON.parse(
			await Bun.file(resolve(import.meta.dir, "../package.json")).text(),
		);
		await Bun.write(
			join(core, "package.json"),
			json({ name: "@afora/core", version: own.version }),
		);
		expect(versionReport(dir).warning).toBeUndefined();
	});

	test("reads the ranges the afora packages use, prereleases as npm does (#319)", () => {
		expect(satisfies("27.1.0-beta.3", ">=27.1.0-beta.2")).toBe(true);
		expect(satisfies("27.1.0-beta.1", ">=27.1.0-beta.2")).toBe(false);
		expect(satisfies("27.1.0", ">=27.1.0-beta.2")).toBe(true);
		expect(satisfies("27.2.0-beta.1", ">=27.1.0-beta.2")).toBe(false);
		expect(satisfies("27.3.1", "^27.1.0")).toBe(true);
		expect(satisfies("28.0.0", "^27.1.0")).toBe(false);
		expect(satisfies("27.0.9", "^27.1.0")).toBe(false);
		expect(satisfies("27.1.0", "27.1.0")).toBe(true);
		expect(satisfies("27.1.0", "~27.1.0 || 28")).toBeUndefined();
	});
});

describe("afora generate and check keep the rules of remotes (#315)", () => {
	const contracts = {
		version: 1,
		useCases: {
			Ping: {
				route: { method: "post", path: "/ping" },
				input: { fields: {} },
				response: { fields: { at: "string" } },
			},
		},
	};
	let hits = 0;
	const server = Bun.serve({
		port: 0,
		fetch(request) {
			hits++;
			const { pathname } = new URL(request.url);
			if (pathname === "/away") {
				return new Response(null, {
					status: 302,
					headers: { location: "https://example.com/contracts" },
				});
			}
			if (pathname === "/large") return new Response(" ".repeat(5_000));
			return Response.json(contracts);
		},
	});
	const specOf = (spec: string) =>
		json({
			version: 1,
			remotes: { ping: { spec, baseUrl: "https://ping.example.com" } },
		});
	const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;

	test("generate pins and check reads no network; every refusal exits 1 and writes nothing (#315)", async () => {
		try {
			const dir = await temp();
			await writeFile(join(dir, "afora.json"), specOf(url("/contracts")));
			const made = await exec(dir, "bun", AFORA, "generate", "--no-discover");
			expect(made.stdout).toContain("afora.remotes.lock.json");
			expect(made.code).toBe(0);
			const before = hits;
			const checked = await exec(dir, "bun", AFORA, "check", "--no-discover");
			expect(checked.code).toBe(0);
			expect(hits).toBe(before);

			for (const [spec, args] of [
				["file:///etc/hosts", []],
				["javascript:alert(1)", []],
				["http://example.com/contracts", []],
				[url("/away"), []],
				[url("/large"), ["--max-bytes", "1000"]],
			] as const) {
				const refused = await temp();
				await writeFile(join(refused, "afora.json"), specOf(spec));
				const failed = await exec(
					refused,
					"bun",
					AFORA,
					"generate",
					"--no-discover",
					...args,
				);
				expect(failed.code).toBe(1);
				expect(
					await Bun.file(join(refused, "afora.remotes.lock.json")).exists(),
				).toBe(false);
				expect(
					await Bun.file(join(refused, "src/domain/application.ts")).exists(),
				).toBe(false);
			}
		} finally {
			server.stop(true);
		}
	});
});
