import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serverOptionsOf } from "../src/cli";
import { type Connected, connect, makeProject, removeProject } from "./project";

const PACKAGES = resolve(import.meta.dir, "../..");

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** Installs the package.json of a first-party package in the project, and lists it. */
async function install(dir: string, pkg: string, name: string) {
	const manifest = await readFile(join(PACKAGES, pkg, "package.json"), "utf8");
	await mkdir(join(dir, "node_modules", name), { recursive: true });
	await writeFile(join(dir, "node_modules", name, "package.json"), manifest);
	const path = join(dir, "package.json");
	const project = JSON.parse(
		await readFile(path, "utf8").catch(() => '{ "name": "app" }'),
	);
	project.dependencies = { ...project.dependencies, [name]: "*" };
	await writeFile(path, JSON.stringify(project, null, 2));
}

const spec = {
	version: 1,
	entities: { Note: { fields: { title: "text" } } },
	repositories: { Notes: { entity: "Note", actions: ["create"] } },
	provider: { use: "drizzle", options: {} },
};

describe("afora-mcp: catalogs found in the packages of the project (#318)", () => {
	test('afora_catalog lists drizzle with package "@afora/drizzle", and a package installed later without a restart (#318)', async () => {
		const dir = await makeProject({ "afora.json": JSON.stringify(spec) });
		projects.push(dir);
		await install(dir, "drizzle", "@afora/drizzle");
		const client = await connect({ project: dir });
		clients.push(client);
		const first = await client.call("afora_catalog", { section: "all" });
		expect(first.data.providers).toContainEqual({
			name: "drizzle",
			module: "@afora/drizzle",
			export: "drizzleProvider",
			package: "@afora/drizzle",
		});
		expect(
			first.data.stages.map((stage: { name: string }) => stage.name),
		).not.toContain("hono");
		expect((await client.call("afora_spec_validate")).data.issues).toEqual([]);

		// Installed while the server runs: the next call sees it.
		await install(dir, "hono", "@afora/hono");
		const second = await client.call("afora_catalog", { section: "all" });
		expect(second.data.stages).toContainEqual({
			name: "hono",
			module: "@afora/hono",
			export: "hono",
			kind: "sink",
			package: "@afora/hono",
			builtin: false,
		});
	});

	test("--no-discover (discover: false) lists only the flags, and a flag replacing a discovered entry says so (#318)", async () => {
		const dir = await makeProject({ "afora.json": JSON.stringify(spec) });
		projects.push(dir);
		await install(dir, "drizzle", "@afora/drizzle");
		const off = await connect({ project: dir, discover: false });
		clients.push(off);
		const catalog = await off.call("afora_catalog", { section: "all" });
		expect(
			catalog.data.providers.map((entry: { name: string }) => entry.name),
		).toEqual(["inMemory"]);
		const issues = (await off.call("afora_spec_validate")).data.issues;
		expect(issues.map((issue: { code: string }) => issue.code)).toContain(
			"unknown_provider",
		);

		const flagged = await connect({
			project: dir,
			providers: [{ name: "drizzle", module: "./db", export: "db" }],
		});
		clients.push(flagged);
		const replaced = await flagged.call("afora_catalog", { section: "all" });
		expect(replaced.data.replaced).toEqual([
			'--providers: "drizzle" replaces the one of @afora/drizzle.',
		]);
		expect(
			replaced.data.providers.filter(
				(entry: { name: string }) => entry.name === "drizzle",
			),
		).toEqual([{ name: "drizzle", module: "./db", export: "db" }]);
		// `replaced` is a note on the catalog: every filtered answer keeps it.
		for (const args of [
			{},
			{ section: "index" },
			{ section: "providers" },
			{ name: "drizzle" },
			{ section: "providers", name: "drizzle" },
		]) {
			const { data } = await flagged.call("afora_catalog", args);
			expect(data.replaced).toEqual(replaced.data.replaced);
		}
		const index = await flagged.call("afora_catalog", { section: "index" });
		expect(
			index.data.sections.map((entry: { section: string }) => entry.section),
		).not.toContain("replaced");
	});

	test("afora-mcp --no-discover turns discovery off (#318)", async () => {
		expect(await serverOptionsOf({ "no-discover": true })).toEqual({
			discover: false,
		});
		expect(await serverOptionsOf({})).toEqual({});
	});
});
