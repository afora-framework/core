/**
 * `afora new package`: what it writes for each kind, and what it refuses
 * (nothing written). The packages it writes are built, tested and checked
 * by `afora check` in tests-packed/new-package.test.ts, on the packed
 * `@afora/core` (`bun run test:new-package`).
 */
import { afterEach, describe, expect, test } from "bun:test";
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
import { join } from "node:path";
import { StdRecordPlugins } from "@afora/core";
import { StdFormulas } from "@afora/core/experimental";
import { type Io, run } from "../src";
import {
	corePeerRangeOf,
	namesOf,
	PACKAGE_KINDS,
	PACKAGE_TEMPLATES_DIR,
	packageNameProblem,
	writePackage,
} from "../src/scaffold";

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-new-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

function memoryIo(cwd: string): Io & { stdout: string; stderr: string } {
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

/** The files under `dir`, relative, sorted; nothing when it does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
	try {
		const entries = await readdir(dir, {
			recursive: true,
			withFileTypes: true,
		});
		return entries
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
			.sort();
	} catch {
		return [];
	}
}

const CATALOG = {
	provider: { providers: [{ name: "audit", export: "auditProvider" }] },
	sink: { stages: [{ name: "audit", export: "auditSink", kind: "sink" }] },
	service: { services: [{ name: "audit", export: "auditService" }] },
	property: undefined,
	// Told whole, as data: compared with the code below.
	formula: {
		formulas: [
			expect.objectContaining({ name: "audit", export: "AuditFormulas" }),
		],
	},
} as const;

const KEYWORD = {
	provider: "afora-provider",
	sink: "afora-sink",
	service: "afora-service",
	property: "afora-plugin",
	formula: "afora-formula",
} as const;

describe("afora new package (#324)", () => {
	test.each(PACKAGE_KINDS)(
		"writes a %s package: package.json with the peers, keywords and catalog, tsconfig, src, a contract test and a README (#324)",
		async (kind) => {
			const cwd = await temp();
			const io = memoryIo(cwd);
			const code = await run(
				["new", "package", `afora-${kind}-audit`, "--kind", kind],
				io,
			);
			expect(io.stderr).toBe("");
			expect(code).toBe(0);
			const dir = join(cwd, `afora-${kind}-audit`);
			expect(await filesUnder(dir)).toEqual([
				".gitignore",
				"README.md",
				"package.json",
				...(kind === "formula" ? ["scripts/catalog.ts"] : []),
				"src/index.ts",
				"tests/contract.test.ts",
				"tsconfig.json",
			]);
			const manifest = JSON.parse(
				await readFile(join(dir, "package.json"), "utf8"),
			);
			expect(manifest.name).toBe(`afora-${kind}-audit`);
			expect(manifest.type).toBe("module");
			expect(manifest.keywords.slice(0, 2)).toEqual(["afora", KEYWORD[kind]]);
			expect(manifest.peerDependencies).toEqual({
				"@afora/core": expect.any(String),
				typebox: "^1",
			});
			expect(manifest.dependencies).toBeUndefined();
			expect(manifest.exports["."]).toEqual({
				types: "./dist/index.d.ts",
				import: "./dist/index.js",
			});
			expect(manifest.files).toEqual(["dist"]);
			expect(manifest.license).toBeUndefined();
			expect(manifest.afora).toEqual(CATALOG[kind]);
			const source = await readFile(join(dir, "src/index.ts"), "utf8");
			expect(source).not.toMatch(/aforaTemplate|AforaTemplate/);
			const contract = {
				provider: "providerContract",
				sink: "httpProviderContract",
				service: "serviceContract",
				property: "propertyContract",
				formula: "formulaContract",
			}[kind];
			expect(
				await readFile(join(dir, "tests/contract.test.ts"), "utf8"),
			).toContain(`${contract}`);
			expect(io.stdout).toContain("Next:");
			expect(io.stdout).toContain(`cd afora-${kind}-audit`);
		},
	);

	test("--license writes the MIT license and names it; --dir chooses the directory (#324)", async () => {
		const cwd = await temp();
		const io = memoryIo(cwd);
		const code = await run(
			[
				"new",
				"package",
				"@acme/afora-audit",
				"--kind",
				"provider",
				"--dir",
				"packages/audit",
				"--license",
			],
			io,
		);
		expect(code).toBe(0);
		const dir = join(cwd, "packages/audit");
		expect(await filesUnder(dir)).toContain("LICENSE");
		const manifest = JSON.parse(
			await readFile(join(dir, "package.json"), "utf8"),
		);
		expect(manifest.name).toBe("@acme/afora-audit");
		expect(manifest.license).toBe("MIT");
		expect(manifest.files).toEqual(["dist", "LICENSE"]);
		expect(await readFile(join(dir, "LICENSE"), "utf8")).toStartWith(
			"MIT License",
		);
	});

	test("--json gives one document with the files and the next commands (#324)", async () => {
		const cwd = await temp();
		const io = memoryIo(cwd);
		const code = await run(
			["new", "package", "afora-sink-koa", "--kind", "sink", "--json"],
			io,
		);
		expect(code).toBe(0);
		const document = JSON.parse(io.stdout);
		expect(document).toMatchObject({
			command: "new",
			ok: true,
			exitCode: 0,
			kind: "sink",
			dir: "afora-sink-koa",
		});
		expect(document.files).toContain("afora-sink-koa/src/index.ts");
		expect(document.next).toContain("bun test");
	});

	const refused: readonly (readonly [string, string[], RegExp])[] = [
		["an invalid name", ["Bad_Name"], /not a valid npm name/],
		["a name with spaces", ["my package"], /not a valid npm name/],
		["a name npm refuses", ["fs"], /not a valid npm name/],
		[
			"a --dir outside the current directory",
			["afora-provider-audit", "--dir", "../elsewhere"],
			/outside the current directory/,
		],
		[
			"an absolute --dir outside the current directory",
			["afora-provider-audit", "--dir", tmpdir()],
			/outside the current directory/,
		],
		[
			"the current directory as --dir",
			["afora-provider-audit", "--dir", "."],
			/current directory/,
		],
		[
			"a name that leaves no name for the code",
			["afora-provider-2fa"],
			/leaves no name/,
		],
		["a built-in catalog name", ["afora-provider-in-memory"], /built in/],
		["a name with ~", ["afora-provider-a~b"], /not a valid npm name/],
	];
	test.each(refused)(
		"refuses %s: exit 1, nothing written (#324)",
		async (_what, args, message) => {
			const cwd = await temp();
			const io = memoryIo(cwd);
			const code = await run(
				["new", "package", ...(args as string[]), "--kind", "provider"],
				io,
			);
			expect(code).toBe(1);
			expect(io.stderr).toMatch(message);
			expect(await readdir(cwd)).toEqual([]);
		},
	);

	test("refuses a target that exists and is not empty: exit 1, no file overwritten (#324)", async () => {
		const cwd = await temp();
		await mkdir(join(cwd, "audit"));
		await writeFile(join(cwd, "audit", "package.json"), "mine");
		const io = memoryIo(cwd);
		const code = await run(
			[
				"new",
				"package",
				"afora-provider-audit",
				"--kind",
				"provider",
				"--dir",
				"audit",
			],
			io,
		);
		expect(code).toBe(1);
		expect(io.stderr).toMatch(/is not empty/);
		expect(await readdir(cwd)).toEqual(["audit"]);
		expect(await readdir(join(cwd, "audit"))).toEqual(["package.json"]);
		expect(await readFile(join(cwd, "audit", "package.json"), "utf8")).toBe(
			"mine",
		);
	});

	test("writes into an empty directory, and refuses a symbolic link that leaves the current directory (#324)", async () => {
		const cwd = await temp();
		await mkdir(join(cwd, "empty"));
		expect(
			await run(
				[
					"new",
					"package",
					"afora-service-mail",
					"--kind",
					"service",
					"--dir",
					"empty",
				],
				memoryIo(cwd),
			),
		).toBe(0);
		expect(await filesUnder(join(cwd, "empty"))).toContain("src/index.ts");

		const outside = await temp();
		await symlink(outside, join(cwd, "link"));
		const io = memoryIo(cwd);
		expect(
			await run(
				[
					"new",
					"package",
					"afora-service-mail",
					"--kind",
					"service",
					"--dir",
					"link/pkg",
				],
				io,
			),
		).toBe(1);
		expect(io.stderr).toMatch(/outside the current directory/);
		expect(await readdir(outside)).toEqual([]);
	});

	test("--kind is required outside a terminal, and takes the five kinds: exit 2 (#324)", async () => {
		const cwd = await temp();
		const none = memoryIo(cwd);
		expect(await run(["new", "package", "afora-x"], none)).toBe(2);
		expect(none.stderr).toMatch(/needs --kind/);
		const wrong = memoryIo(cwd);
		expect(
			await run(["new", "package", "afora-x", "--kind", "plugin"], wrong),
		).toBe(2);
		expect(wrong.stderr).toMatch(
			/--kind takes provider, sink, service, property, formula/,
		);
		const sub = memoryIo(cwd);
		expect(await run(["new", "app", "x", "--kind", "provider"], sub)).toBe(2);
		expect(await readdir(cwd)).toEqual([]);
	});

	const clashes: readonly (readonly [string, string, RegExp])[] = [
		["afora-plugin-type", "property", /would declare Type/],
		["afora-service-map", "service", /would declare Map/],
		["afora-service-exception-layers", "service", /ExceptionLayers/],
		["afora-plugin-std", "property", /would declare Std/],
		["afora-plugin-optional", "property", /a key every blueprint context has/],
	];
	test.each(clashes)(
		"refuses %s (%s), whose code would not compile: exit 1, nothing written (#324)",
		async (name, kind, message) => {
			const cwd = await temp();
			const io = memoryIo(cwd);
			const code = await run(["new", "package", name, "--kind", kind], io);
			expect(code).toBe(1);
			expect(io.stderr).toMatch(message);
			expect(await readdir(cwd)).toEqual([]);
		},
	);

	test("a write that fails leaves no directory behind, parents included (#324)", async () => {
		const cwd = await temp();
		// `a` as a file and as a directory: the second write fails.
		const files = [
			{ path: "a", text: "file" },
			{ path: "a/b", text: "file" },
		];
		await expect(
			writePackage(join(cwd, "x", "y", "pkg"), files, false),
		).rejects.toThrow();
		expect(await readdir(cwd)).toEqual([]);
		await mkdir(join(cwd, "kept"));
		await expect(
			writePackage(join(cwd, "kept", "new", "pkg"), files, false),
		).rejects.toThrow();
		expect(await readdir(cwd)).toEqual(["kept"]);
		expect(await readdir(join(cwd, "kept"))).toEqual([]);
	});

	test("afora new package --help prints its usage (#324)", async () => {
		const io = memoryIo(process.cwd());
		expect(await run(["new", "--help"], io)).toBe(0);
		expect(io.stdout).toContain("afora new package <name> --kind");
	});
});

describe("the names and ranges of a new package (#324)", () => {
	test("the code takes the name without scope, afora- and the kind, in camel case (#324)", () => {
		expect(namesOf("afora-provider-audit-log", "provider")).toEqual({
			name: "afora-provider-audit-log",
			camel: "auditLog",
			pascal: "AuditLog",
			export: "auditLogProvider",
		});
		expect(namesOf("@acme/afora-koa", "sink").export).toBe("koaSink");
		expect(namesOf("afora-plugin-sku", "property").pascal).toBe("Sku");
		expect(namesOf("afora-formula-audit", "formula").export).toBe(
			"AuditFormulas",
		);
		expect(namesOf("mailer", "service").export).toBe("mailerService");
	});

	test("npm names: scoped and plain ones pass, the rest is told why (#324)", () => {
		expect(packageNameProblem("afora-provider-x")).toBeUndefined();
		expect(packageNameProblem("@acme/afora-x")).toBeUndefined();
		expect(packageNameProblem("")).toBeDefined();
		expect(packageNameProblem("UPPER")).toBeDefined();
		expect(packageNameProblem(".hidden")).toBeDefined();
		expect(packageNameProblem("@acme")).toBeDefined();
		expect(packageNameProblem("a/b")).toBeDefined();
		expect(packageNameProblem("node_modules")).toBeDefined();
		expect(packageNameProblem("x".repeat(215))).toBeDefined();
		expect(packageNameProblem("a~b")).toBeDefined();
		expect(packageNameProblem("@a~b/c")).toBeUndefined();
	});

	test("the peer range follows VERSIONING.md: ^x.y.z for a release, bounded for a prerelease (#324)", () => {
		expect(corePeerRangeOf("27.1.0")).toBe("^27.1.0");
		expect(corePeerRangeOf("27.1.0-beta.3")).toBe(">=27.1.0-beta.3 <28");
		expect(corePeerRangeOf("27.2.0", true)).toBe("~27.2.0");
		expect(corePeerRangeOf("27.2.0-beta.6", true)).toBe(
			">=27.2.0-beta.6 <27.3",
		);
	});

	test("a formula package takes no name of a standard formula or record plugin (#654)", () => {
		for (const name of [
			...Object.keys(StdFormulas.formulas),
			...Object.keys(StdRecordPlugins.plugins),
		]) {
			const dashed = name.replace(/[A-Z]/g, (letter) => `-${letter}`);
			expect(() =>
				namesOf(`afora-formula-${dashed.toLowerCase()}`, "formula"),
			).toThrow("built in");
		}
	});

	test("the templates have no node: import, Buffer or Bun API in src/ (#324)", async () => {
		for (const kind of PACKAGE_KINDS) {
			const source = await readFile(
				join(PACKAGE_TEMPLATES_DIR, kind, "src/index.ts"),
				"utf8",
			);
			expect(source).not.toMatch(/["']node:/);
			expect(source).not.toMatch(/\bBuffer\b/);
			expect(source).not.toMatch(/\bBun\./);
		}
	});
});
