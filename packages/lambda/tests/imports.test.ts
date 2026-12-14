import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

const codeOf = (text: string): string =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the imports of @afora/lambda", () => {
	test("no module of the package imports a runtime module (node:, bun:, Buffer) (#332)", () => {
		const offenders: string[] = [];
		for (const { file, text } of sources) {
			const code = codeOf(text);
			for (const match of code.matchAll(
				/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g,
			)) {
				const specifier = match[1] as string;
				if (specifier.startsWith(".")) continue;
				if (specifier !== "@afora/core")
					offenders.push(`${file}: ${specifier}`);
			}
			if (/\bBuffer\b|\bBun\.|\bprocess\./.test(code))
				offenders.push(`${file}: Buffer, Bun or process`);
		}
		expect(sources.length).toBeGreaterThan(3);
		expect(offenders).toEqual([]);
	});

	test("the README of the package is in the Packages section of the docs nav (#332)", async () => {
		const nav = await Bun.file(
			join(import.meta.dir, "../../../docs/nav.json"),
		).json();
		const packages = (
			nav.sections as { title: string; pages: { path: string }[] }[]
		).find((section) => section.title === "Packages");
		expect(
			packages?.pages.some((page) => page.path === "packages/lambda/README.md"),
		).toBe(true);
	});
});
