import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

test("no module imports a runtime module or a Redis driver (#336)", () => {
	const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));
	const offenders: string[] = [];
	for (const file of files) {
		const code = readFileSync(join(SRC, file), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/^\s*\/\/.*$/gm, "");
		for (const match of code.matchAll(
			/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g,
		)) {
			const specifier = match[1] as string;
			if (
				!specifier.startsWith(".") &&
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
	expect(files.length).toBeGreaterThan(7);
	expect(offenders).toEqual([]);
});
