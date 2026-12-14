import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

const codeOf = (text: string): string =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the imports of @afora/mail", () => {
	test("no module imports a runtime module (node:, bun:, Buffer): node:net and node:tls are looked up when sending (#330)", () => {
		const offenders: string[] = [];
		for (const { file, text } of sources) {
			const code = codeOf(text);
			for (const match of code.matchAll(
				/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g,
			)) {
				const specifier = match[1] as string;
				if (specifier.startsWith(".")) continue;
				if (
					![
						"@afora/core",
						"@afora/core/adapters",
						"@afora/core/testing",
					].includes(specifier)
				) {
					offenders.push(`${file}: ${specifier}`);
				}
			}
			if (/\bBuffer\b|\bBun\./.test(code))
				offenders.push(`${file}: Buffer or Bun`);
		}
		expect(sources.length).toBeGreaterThan(5);
		expect(offenders).toEqual([]);
	});
});
