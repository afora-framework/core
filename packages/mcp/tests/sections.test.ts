import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { docsLibrary, pageNameOf } from "../src/docs";
import { sectionsOf, sectionText, slugOf } from "../src/sections";
import { ROOT } from "./cards-support";

const PAGE = [
	"# Page",
	"intro",
	"## `jwt` and Keys",
	"a",
	"```sh",
	"# not a heading",
	"```",
	"### Nested",
	"b",
	"````md",
	"```",
	"## not one either",
	"```",
	"````",
	"## Other",
	"<!-- card: x | keywords: a -->",
	"c",
	"<!-- /card -->",
	"## Other",
	"d",
].join("\n");

const text = (anchor: string) => sectionText(PAGE, anchor);

describe("the sections of a page (#465)", () => {
	test("a section goes to the next heading of its level, nested ones included (#465)", () => {
		expect(text("jwt-and-keys")).toStartWith("## `jwt` and Keys\na\n");
		expect(text("jwt-and-keys")).toContain("### Nested\nb");
		expect(text("jwt-and-keys")).not.toContain("## Other");
		expect(text("nested")).toStartWith("### Nested\nb\n");
		expect(text("missing")).toBeUndefined();
	});

	test("a # line inside a fence is not a heading (#465)", () => {
		const anchors = sectionsOf(PAGE.split("\n")).map(({ anchor }) => anchor);
		expect(anchors).toEqual([
			"page",
			"jwt-and-keys",
			"nested",
			"other",
			"other-1",
		]);
	});

	test("a repeated heading has an anchor of its own, and card markers are left out (#465)", () => {
		expect(text("other")).toBe("## Other\nc\n");
		expect(text("other-1")).toBe("## Other\nd\n");
	});

	test("every link of the shipped pages to a section of one finds it, as docs:links does (#465)", () => {
		const { pages, read } = docsLibrary();
		const byName = new Map(pages.map((page) => [page.name, page]));
		let links = 0;
		const broken: string[] = [];
		for (const page of pages) {
			for (const [, path = "", anchor = ""] of read(page)
				.replace(/^```[\s\S]*?^```/gm, "")
				.replace(/`[^`\n]*`/g, "")
				.matchAll(/\]\(([^)\s:#]*)#([^)\s]+)\)/g)) {
				const source = path
					? normalize(join(dirname(page.source), path))
					: page.source;
				const target = byName.get(pageNameOf(source) ?? "");
				if (!target) continue;
				links++;
				if (sectionText(read(target), anchor) === undefined)
					broken.push(`${page.name}: ${path}#${anchor}`);
			}
		}
		expect(links).toBeGreaterThan(50);
		expect(broken).toEqual([]);
	});

	test("the anchors are made as scripts/check-doc-links.ts makes them (#465)", () => {
		const script = readFileSync(
			join(ROOT, "scripts/check-doc-links.ts"),
			"utf8",
		);
		const rule = (source: string) =>
			/heading\s*\.toLowerCase\(\)[\s\S]*?;/.exec(source)?.[0];
		const ours = readFileSync(
			join(ROOT, "packages/mcp/src/sections.ts"),
			"utf8",
		);
		expect(rule(script)).toBeDefined();
		expect(rule(ours)).toBe(rule(script));
		expect(slugOf("`auth.jwt` & the Sink")).toBe("authjwt--the-sink");
	});
});
