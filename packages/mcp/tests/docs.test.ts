import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	docsLibrary,
	libraryAt,
	llmsTxtOf,
	pageNameOf,
	pagesOfNav,
} from "../src/docs";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const ROOT = resolve(import.meta.dir, "../../..");
const PACKAGE = resolve(import.meta.dir, "..");

async function setup(
	files: Record<string, string> = {},
	options: { app?: string } = {},
) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, ...options });
	clients.push(client);
	return { dir, client };
}

describe("afora_docs (#309)", () => {
	test("lists the packaged pages, and returns a page by name (#309)", async () => {
		const { client } = await setup();
		const listed = await client.call("afora_docs");
		const names = listed.data.pages.map((page: { name: string }) => page.name);
		expect(names).toContain("auth");
		expect(names).toContain("afora-json");
		expect(names).toContain("recipes/soft-delete");
		expect(names).toContain("packages/hono");
		const page = await client.call("afora_docs", { name: "auth" });
		expect(page.isError).toBe(false);
		expect(page.data.title).toBe("Access");
		expect(page.data.text).toBe(
			await readFile(join(ROOT, "docs/auth.md"), "utf8"),
		);
	});

	test("rejects a name that is not a packaged page: no path traversal (#309)", async () => {
		const { client } = await setup();
		for (const name of [
			"../package",
			"../../package.json",
			"docs/auth.md",
			"auth.md",
			"/etc/passwd",
			"..%2Fpackage",
			"brand",
			"site",
			"plans/08-beta-2",
			"constructor",
			"__proto__",
		]) {
			const result = await client.call("afora_docs", { name });
			expect(result.isError).toBe(true);
			expect(result.data).toContain("is not a page of the documentation");
		}
		expect((await client.call("afora_docs", { name: 1 })).isError).toBe(true);
		expect(
			(await client.call("afora_docs", { name: "auth", search: "access" }))
				.isError,
		).toBe(true);
	});

	test("finds the pages that contain a term (#309)", async () => {
		const { client } = await setup();
		const found = await client.call("afora_docs", { search: "requiredScopes" });
		expect(found.isError).toBe(false);
		expect(found.data.pages.length).toBeGreaterThan(0);
		for (const page of found.data.pages) {
			expect(page.lines.length).toBeGreaterThan(0);
			expect(page.lines.join("\n").toLowerCase()).toContain("requiredscopes");
		}
		const none = await client.call("afora_docs", {
			search: "no page has this term zx81",
		});
		expect(none.data.pages).toEqual([]);
	});

	test("the closed list comes from docs/nav.json, every name unique, and llms.txt indexes it (#309)", async () => {
		const nav = JSON.parse(await readFile(join(ROOT, "docs/nav.json"), "utf8"));
		const pages = pagesOfNav(nav);
		expect(new Set(pages.map((page) => page.name)).size).toBe(pages.length);
		expect(docsLibrary().pages).toEqual(pages);
		expect(pageNameOf("README.md")).toBe("introduction");
		expect(pageNameOf("docs/README.md")).toBe("overview");
		expect(pageNameOf("packages/codegen/afora.schema.json")).toBeUndefined();
		expect(pageNameOf("docs/brand.md")).toBeUndefined();
		const llms = llmsTxtOf(pages, "1.2.3");
		expect(llms.startsWith("# afora\n")).toBe(true);
		for (const page of pages) {
			expect(llms).toContain(`(docs/${page.name}.md)`);
		}
	});

	test("installed, the pages are read from dist/../docs/pages.json (#309)", async () => {
		const pkg = await mkdtemp(join(tmpdir(), "afora-mcp-installed-"));
		try {
			await mkdir(join(pkg, "dist"));
			await mkdir(join(pkg, "docs", "recipes"), { recursive: true });
			const page = {
				name: "recipes/only",
				title: "Only",
				section: "Recipes",
				type: "recipe",
				source: "docs/recipes/only.md",
			};
			await writeFile(join(pkg, "docs/pages.json"), JSON.stringify([page]));
			await writeFile(join(pkg, "docs/recipes/only.md"), "# Only\n");
			const library = libraryAt(join(pkg, "dist"));
			expect(library.pages).toEqual([page]);
			expect(library.read(page)).toBe("# Only\n");
			// Without packaged pages there is nothing to read, not the checkout.
			expect(libraryAt(join(tmpdir(), "nowhere", "dist")).pages).toEqual([]);
		} finally {
			await rm(pkg, { recursive: true, force: true });
		}
	});

	test("the package tarball contains the pages and llms.txt (#309)", async () => {
		const built = Bun.spawnSync(["bun", "scripts/docs.ts"], { cwd: PACKAGE });
		expect(built.exitCode).toBe(0);
		const packed = Bun.spawnSync(["bun", "pm", "pack", "--dry-run"], {
			cwd: PACKAGE,
		});
		const listing = `${packed.stdout.toString()}${packed.stderr.toString()}`;
		expect(packed.exitCode).toBe(0);
		expect(listing).toContain("llms.txt");
		expect(listing).toContain("docs/pages.json");
		expect(listing).toContain("docs/auth.md");
		expect(listing).toContain("docs/recipes/soft-delete.md");
		const shipped = JSON.parse(
			await readFile(join(PACKAGE, "docs/pages.json"), "utf8"),
		);
		expect(shipped).toEqual(docsLibrary().pages);
	});
});
