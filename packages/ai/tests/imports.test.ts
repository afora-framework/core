import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

test("the entries load without a runtime module or an SDK (#370)", async () => {
	const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
		(file) => file.endsWith(".ts"),
	);
	const offenders: string[] = [];
	for (const file of files) {
		const code = readFileSync(join(SRC, file), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/^\s*\/\/.*$/gm, "");
		for (const match of code.matchAll(
			/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g,
		)) {
			const specifier = match[1] as string;
			if (
				!specifier.startsWith(".") &&
				specifier !== "@afora/core" &&
				specifier !== "@afora/core/adapters" &&
				specifier !== "@afora/core/experimental" &&
				specifier !== "@afora/core/testing"
			) {
				offenders.push(`${file}: ${specifier}`);
			}
		}
		if (/\bBuffer\b|\bBun\./.test(code))
			offenders.push(`${file}: Buffer or Bun`);
	}
	expect(files.length).toBeGreaterThan(4);
	expect(offenders).toEqual([]);
	expect((await import("@afora/ai")).Model.name).toBe("model");
	await import("@afora/ai/testing");
});
