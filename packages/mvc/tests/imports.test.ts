import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

/** `text` without its comments, where examples import other entries. */
const codeOf = (text: string): string =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every module `text` imports or re-exports, static or dynamic. */
function specifiersOf(source: string): string[] {
	const text = codeOf(source);
	const found: string[] = [];
	for (const match of text.matchAll(
		/(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g,
	)) {
		found.push(match[1] as string);
	}
	for (const match of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
		found.push(match[1] as string);
	}
	return found;
}

describe("the imports of @afora/mvc", () => {
	test("it has source files to check (#312)", () => {
		expect(sources.map(({ file }) => file).sort()).toContain("index.ts");
	});

	test("nothing of @afora/core is imported beyond @afora/core/client (#312)", () => {
		const offenders: string[] = [];
		for (const { file, text } of sources) {
			for (const specifier of specifiersOf(text)) {
				if (specifier.startsWith(".")) continue;
				if (specifier !== "@afora/core/client") {
					offenders.push(`${file}: ${specifier}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});
});
