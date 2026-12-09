import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generate, resolveExtended, type Spec, SpecLoadError } from "../src";

const dirs: string[] = [];
afterAll(() =>
	Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))),
);

const libSpec = {
	version: 1,
	name: "lib",
	output: { dir: "src/domain" },
	blueprints: { Address: { fields: { street: "string" } } },
};

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** A package `name` at `dir` (a workspace member): its package.json and afora.json. */
async function member(dir: string, name: string, spec: unknown): Promise<void> {
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "package.json"),
		json({
			name,
			version: "1.0.0",
			exports: { ".": "./src/domain/index.ts", "./afora.json": "./afora.json" },
		}),
	);
	await writeFile(join(dir, "afora.json"), json(spec));
}

/** The link `<project>/node_modules/<name>` to `target` (relative when it is inside the project). */
async function link(project: string, name: string, target: string) {
	const at = join(project, "node_modules", name);
	await mkdir(dirname(at), { recursive: true });
	await symlink(target, at);
}

/**
 * A Bun/npm/pnpm workspace beside a directory outside it, real paths:
 * `package.json` with `workspaces`, `packages/lib` and `node_modules/@acme/lib`
 * linking to it.
 */
async function workspace(
	lib: unknown = libSpec,
): Promise<{ project: string; outside: string; libDir: string }> {
	const base = await realpath(await mkdtemp(join(tmpdir(), "afora-ws-")));
	dirs.push(base);
	const project = join(base, "project");
	const outside = join(base, "outside");
	await mkdir(outside);
	await mkdir(project);
	await writeFile(
		join(project, "package.json"),
		json({
			name: "acme",
			private: true,
			workspaces: ["packages/*"],
			dependencies: { "@acme/lib": "workspace:*" },
		}),
	);
	const libDir = join(project, "packages/lib");
	await member(libDir, "@acme/lib", lib);
	await link(project, "@acme/lib", "../../packages/lib");
	return { project, outside, libDir };
}

const extend = (project: string, ...refs: string[]) =>
	resolveExtended({ version: 1, extends: refs }, join(project, "afora.json"), {
		root: project,
	});

const failure = (promise: Promise<unknown>): Promise<unknown> =>
	promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);

const nameOf = (resolved: unknown) =>
	(resolved as { spec?: { name?: string } } | undefined)?.spec?.name;

describe("extends of a workspace package: resolveExtended with a root", () => {
	test("a package linked in node_modules to a directory inside the root is read (#279)", async () => {
		const { project } = await workspace();
		const extended = await extend(project, "@acme/lib");
		expect(nameOf(extended["@acme/lib"])).toBe("lib");
	});

	test("a workspace package is read when the link is absolute, as pnpm and npm may make it (#279)", async () => {
		const { project, libDir } = await workspace();
		await rm(join(project, "node_modules/@acme/lib"));
		await symlink(libDir, join(project, "node_modules/@acme/lib"));
		const extended = await extend(project, "@acme/lib");
		expect(nameOf(extended["@acme/lib"])).toBe("lib");
	});

	test("a workspace package of an unscoped name is read (#279)", async () => {
		const { project } = await workspace();
		await member(join(project, "packages/shared"), "shared", {
			version: 1,
			name: "shared",
		});
		await link(project, "shared", "../packages/shared");
		const extended = await extend(project, "shared");
		expect(nameOf(extended.shared)).toBe("shared");
	});

	test("what a workspace package extends by a relative path is read from its real path (#279)", async () => {
		const { project, libDir } = await workspace({
			...libSpec,
			extends: ["./base"],
		});
		await mkdir(join(libDir, "base"));
		await writeFile(
			join(libDir, "base/afora.json"),
			json({ version: 1, name: "base" }),
		);
		const extended = await extend(project, "@acme/lib");
		const lib = extended["@acme/lib"];
		expect(nameOf(lib)).toBe("lib");
		expect(nameOf(lib?.extends?.["./base"])).toBe("base");
	});

	test("a workspace package may extend another workspace package by name (#279)", async () => {
		const { project } = await workspace({
			...libSpec,
			extends: ["@acme/base"],
		});
		await member(join(project, "packages/base"), "@acme/base", {
			version: 1,
			name: "base",
		});
		await link(project, "@acme/base", "../../packages/base");
		const extended = await extend(project, "@acme/lib");
		expect(nameOf(extended["@acme/lib"]?.extends?.["@acme/base"])).toBe("base");
	});

	test("a link inside the root to a spec that extends outside the root is refused (#279)", async () => {
		const { project, outside } = await workspace({
			...libSpec,
			extends: ["../../../outside"],
		});
		await writeFile(
			join(outside, "afora.json"),
			json({ version: 1, name: "OUTSIDE-SPEC" }),
		);
		const error = await failure(extend(project, "@acme/lib"));
		expect(error).toBeInstanceOf(SpecLoadError);
		expect(String(error)).not.toContain("OUTSIDE-SPEC");
	});

	test("a workspace package whose output.dir leaves the root is refused (#279)", async () => {
		const { project } = await workspace({
			...libSpec,
			output: { dir: "../../../outside/src" },
		});
		expect(await failure(extend(project, "@acme/lib"))).toBeInstanceOf(
			SpecLoadError,
		);
	});

	test("a workspace package whose afora.json is a link out of the root is refused (#279)", async () => {
		const { project, outside, libDir } = await workspace();
		await writeFile(
			join(outside, "afora.json"),
			json({ version: 1, name: "OUTSIDE-SPEC" }),
		);
		await rm(join(libDir, "afora.json"));
		await symlink(join(outside, "afora.json"), join(libDir, "afora.json"));
		const error = await failure(extend(project, "@acme/lib"));
		expect(error).toBeInstanceOf(SpecLoadError);
		expect(String(error)).not.toContain("OUTSIDE-SPEC");
	});

	test("a link in node_modules to a directory outside the root stays refused, with no path in the message (#279)", async () => {
		const { project, outside } = await workspace();
		await member(join(outside, "linked"), "linked", {
			version: 1,
			name: "OUTSIDE-SPEC",
		});
		await link(project, "linked", join(outside, "linked"));
		const error = await failure(extend(project, "linked"));
		expect(error).toBeInstanceOf(SpecLoadError);
		const message = (error as Error).message;
		expect(message).not.toContain("OUTSIDE-SPEC");
		expect(message).not.toContain(outside);
		expect(message).not.toContain(tmpdir());
	});

	test("a link to outside the root through a link inside it stays refused (#279)", async () => {
		const { project, outside } = await workspace();
		await member(join(outside, "hop"), "hop", { version: 1, name: "HOP" });
		await symlink(join(outside, "hop"), join(project, "packages/hop"));
		await link(project, "hop", "../packages/hop");
		expect(await failure(extend(project, "hop"))).toBeInstanceOf(SpecLoadError);
	});

	test("a workspace package that does not export ./afora.json is not read (#279)", async () => {
		const { project, libDir } = await workspace();
		await writeFile(
			join(libDir, "package.json"),
			json({ name: "@acme/lib", exports: { ".": "./src/domain/index.ts" } }),
		);
		expect(await failure(extend(project, "@acme/lib"))).toBeInstanceOf(
			SpecLoadError,
		);
	});

	test("without a root, the workspace package is read as before (#279)", async () => {
		const { project } = await workspace();
		const extended = await resolveExtended(
			{ version: 1, extends: ["@acme/lib"] },
			join(project, "afora.json"),
		);
		expect(nameOf(extended["@acme/lib"])).toBe("lib");
	});
});

describe("extends of a workspace package: what is generated", () => {
	test("imports the library by its package name and extends its application (#279)", async () => {
		const { project } = await workspace();
		const spec: Spec = {
			version: 1,
			name: "shop",
			output: { dir: "src/domain" },
			extends: ["@acme/lib"],
			blueprints: { Order: { fields: { address: "Address" } } },
		};
		const extended = await resolveExtended(spec, join(project, "afora.json"), {
			root: project,
		});
		const application = generate(spec, extended).find((file) =>
			file.path.endsWith("application.ts"),
		)?.contents as string;
		expect(application).toContain('import { App as LibApp } from "@acme/lib";');
		expect(application).toContain("extends: [LibApp]");
	});
});
