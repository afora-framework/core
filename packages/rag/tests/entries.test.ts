import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");

describe("the entries of @afora/rag", () => {
	test("load, and `.` exports nothing (#395)", async () => {
		expect(Object.keys(await import("@afora/rag"))).toEqual([]);
		expect(Object.keys(await import("@afora/rag/experimental")).sort()).toEqual(
			[
				"BrokenIndex",
				"EmbedderMismatch",
				"ForeignVectorStore",
				"IndexLocked",
				"InvalidRetrieval",
				"InvalidVector",
				"UnknownIndexFormat",
				"VectorStoreRequired",
				"applyIndex",
				"chunksOf",
				"hybridRetriever",
				"inMemoryVectorStore",
				"indexFileOf",
				"lexicalRanker",
				"planIndex",
			],
		);
		expect(Object.keys(await import("@afora/rag/testing")).sort()).toEqual([
			"embedderContract",
			"fakeEmbedder",
			"vectorStoreContract",
		]);
	});

	test("every export has a promote when: comment right above it (#395)", () => {
		for (const file of ["experimental.ts", "testing.ts"]) {
			const lines = read(file).split("\n");
			const missing = lines.filter((line, index) => {
				if (!line.startsWith("export")) return false;
				for (let above = index - 1; above >= 0; above--) {
					const text = (lines[above] as string).trim();
					if (!text.startsWith("//")) return true;
					if (/\/\/ promote when: \S/.test(text)) return false;
				}
				return true;
			});
			expect(missing, file).toEqual([]);
		}
	});

	test("no module imports a node: module or uses Buffer or Bun (#395)", () => {
		const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));
		const offenders: string[] = [];
		for (const file of files) {
			const code = read(file)
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/^\s*\/\/.*$/gm, "");
			for (const match of code.matchAll(
				/(?:from\s+|import\s*\(\s*|^import\s+)["']([^"']+)["']/gm,
			)) {
				const specifier = match[1] as string;
				if (
					!specifier.startsWith(".") &&
					specifier !== "@afora/core" &&
					specifier !== "@afora/core/experimental" &&
					specifier !== "typebox" &&
					specifier !== "@afora/core/adapters" &&
					specifier !== "@afora/core/testing"
				)
					offenders.push(`${file}: ${specifier}`);
			}
			if (/\bBuffer\b|\bBun\./.test(code))
				offenders.push(`${file}: Buffer or Bun`);
		}
		expect(files.length).toBeGreaterThan(4);
		expect(offenders).toEqual([]);
	});
});
