import { describe, expect, test } from "bun:test";
import { docChunksOf } from "../src/doc-chunks";
import { type DocPage, docsLibrary, type Library } from "../src/docs";

const PAGES: Record<string, string> = {
	auth: [
		"# Auth",
		"",
		"Who calls.",
		"",
		"## Tokens",
		"",
		"<!-- card: tokens -->",
		"A token expires.",
		"<!-- /card -->",
		"",
		"```bash",
		"# not a heading",
		"```",
		"",
		"## Empty",
		"",
		"### Inside",
		"",
		"Deeper.",
		"",
		"## Tokens",
		"",
		"Again.",
	].join("\n"),
	changelog: "# Changelog\n\n## 1.0.0\n\nEverything.",
};

const library = (pages: Record<string, string> = PAGES): Library => ({
	pages: Object.keys(pages).map(
		(name): DocPage => ({
			name,
			title: name === "auth" ? "Authentication" : "Changelog",
			section: "Guides",
			type: "guide",
			source: name === "auth" ? "docs/auth.md" : "CHANGELOG.md",
		}),
	),
	read: (page) => pages[page.name] as string,
	cards: () => ({ entries: [], weights: new Map() }),
});

describe("the documentation split by heading", () => {
	test("gives a chunk per heading with text, named `page#anchor` (#399)", () => {
		const chunks = docChunksOf(library());
		expect(chunks.map((chunk) => chunk.name)).toEqual([
			"auth#auth",
			"auth#tokens",
			"auth#inside",
			"auth#tokens-1",
		]);
		for (const chunk of chunks) {
			expect(chunk.id).toBe(`doc:${chunk.name}`);
			expect(chunk.kind).toBe("doc");
			expect(chunk.metadata).toEqual({ scope: "docs" });
			expect(chunk.source).toEqual({ file: "auth" });
			expect(chunk.refs).toEqual([]);
		}
	});

	test("keeps under each heading only its own lines, with the title of the page (#399)", () => {
		const [, tokens] = docChunksOf(library());
		expect(tokens?.text).toBe(
			"page: Authentication\n## Tokens\n\nA token expires.\n\n```bash\n# not a heading\n```",
		);
	});

	test("is made once for a library (#399)", () => {
		const one = library();
		expect(docChunksOf(one)).toBe(docChunksOf(one));
		expect(docChunksOf(one)).not.toBe(docChunksOf(library()));
	});

	test("covers every page of this version but the changelog, each id once (#399)", () => {
		const chunks = docChunksOf(docsLibrary());
		const ids = new Set(chunks.map((chunk) => chunk.id));
		expect(ids.size).toBe(chunks.length);
		const pages = new Set(chunks.map((chunk) => chunk.source?.file));
		expect([...pages].sort()).toEqual(
			docsLibrary()
				.pages.filter((page) => page.source !== "CHANGELOG.md")
				.map((page) => page.name)
				.sort(),
		);
	});
});
