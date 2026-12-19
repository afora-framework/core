import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_INSTRUCTIONS } from "@afora/codegen";

/** One page of the documentation the package ships. */
export interface DocPage {
	/** What `afora_docs` takes: `auth`, `recipes/soft-delete`, `packages/hono`. */
	readonly name: string;
	readonly title: string;
	/** The section of the documentation site the page is in. */
	readonly section: string;
	/** `guide`, `concept`, `recipe`, `reference` or `project`. */
	readonly type: string;
	/** The path of the page in the repository (`docs/auth.md`). */
	readonly source: string;
}

interface Nav {
	readonly sections: readonly {
		readonly title: string;
		readonly pages: readonly {
			readonly title: string;
			readonly path: string;
			readonly type?: string;
		}[];
	}[];
}

/**
 * Pages of the site that are about the repository rather than using afora
 * (benchmark tables, contributing, the brand, the site itself): not shipped.
 */
const NOT_SHIPPED = new Set([
	"bench/RESULTS.md",
	"CONTRIBUTING.md",
	"docs/brand.md",
	"docs/site.md",
]);

/** The name of a page from its path in the repository; `undefined` for one that is not shipped. */
export function pageNameOf(path: string): string | undefined {
	if (!path.endsWith(".md") || NOT_SHIPPED.has(path)) return undefined;
	if (path === "README.md") return "introduction";
	if (path === "docs/README.md") return "overview";
	const pkg = path.match(/^packages\/([a-z0-9-]+)\/README\.md$/);
	if (pkg) return `packages/${pkg[1]}`;
	const doc = path.match(/^docs\/([a-z0-9-]+(?:\/[a-z0-9-]+)?)\.md$/);
	if (doc) return doc[1];
	const top = path.match(/^([A-Z]+)\.md$/);
	if (top) return (top[1] as string).toLowerCase();
	return undefined;
}

/** The pages of `docs/nav.json` the package ships, in the order of the site. */
export function pagesOfNav(nav: Nav): DocPage[] {
	const pages: DocPage[] = [];
	for (const section of nav.sections) {
		for (const page of section.pages) {
			const name = pageNameOf(page.path);
			if (name === undefined) continue;
			pages.push({
				name,
				title: page.title,
				section: section.title,
				type: page.type ?? "guide",
				source: page.path,
			});
		}
	}
	return pages;
}

/** The `llms.txt` of the shipped pages: a title, a line, what an agent does with the server, then each page under its section. */
export function llmsTxtOf(pages: readonly DocPage[], version: string): string {
	const lines = [
		"# afora",
		"",
		`> afora is domain modeling on TypeBox: properties, blueprints, records, entities, repositories, use cases and outputs, with Standard Schema on every field. These are the pages of its documentation for version ${version}, as @afora/mcp ships them; an agent reads one with the afora_docs tool of the afora MCP server, by the name given on its line.`,
		"",
		"With the afora MCP server (`bunx @afora/cli init` sets it up):",
		"",
		...AGENT_INSTRUCTIONS.map((line) => `- ${line}`),
	];
	let section: string | undefined;
	for (const page of pages) {
		if (page.section !== section) {
			section = page.section;
			lines.push("", `## ${section}`, "");
		}
		lines.push(
			`- [${page.title}](docs/${page.name}.md): ${page.type}, name \`${page.name}\``,
		);
	}
	return `${lines.join("\n")}\n`;
}

/** Where the pages are read from: the package (built), else the repository (a checkout). */
export interface Library {
	readonly pages: readonly DocPage[];
	read(page: DocPage): string;
}

let library: Library | undefined;

/** The pages this installation of the package has. */
export function docsLibrary(): Library {
	library ??= libraryAt(dirname(fileURLToPath(import.meta.url)));
	return library;
}

/**
 * The pages for a module in `here`: those of the checkout when `here` is
 * its `src`, else the packaged ones in `here/../docs` (`dist/../docs`).
 */
export function libraryAt(here: string): Library {
	// Run from the sources of a checkout: src/../../../docs/nav.json, so the
	// pages are the ones of the working tree.
	const root = join(here, "..", "..", "..");
	const nav = join(root, "docs", "nav.json");
	if (basename(here) === "src" && existsSync(nav)) {
		const pages = pagesOfNav(JSON.parse(readFileSync(nav, "utf8")) as Nav);
		return {
			pages,
			read: (page) => readFileSync(join(root, page.source), "utf8"),
		};
	}
	// Installed: dist/../docs holds pages.json and one file per page.
	const shipped = join(here, "..", "docs");
	if (existsSync(join(shipped, "pages.json"))) {
		const pages = JSON.parse(
			readFileSync(join(shipped, "pages.json"), "utf8"),
		) as DocPage[];
		return {
			pages,
			read: (page) => readFileSync(join(shipped, `${page.name}.md`), "utf8"),
		};
	}
	return { pages: [], read: () => "" };
}
