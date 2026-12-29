import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

const codeOf = (text: string): string =>
	text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the imports of @afora/storage", () => {
	test("no module imports a runtime module (node:, bun:, Buffer, Bun) when it loads; node:fs comes from process.getBuiltinModule on use (#331)", () => {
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
						"@afora/core/experimental",
						"@afora/core/testing",
						// A peer of the package, which runs anywhere.
						"typebox",
					].includes(specifier)
				) {
					offenders.push(`${file}: ${specifier}`);
				}
			}
			if (/\bBuffer\b|\bBun\./.test(code))
				offenders.push(`${file}: Buffer or Bun`);
		}
		expect(sources.length).toBeGreaterThan(8);
		expect(offenders).toEqual([]);
		const local =
			sources.find(({ file }) => file.endsWith("local.ts"))?.text ?? "";
		expect(local).toContain('getBuiltinModule?.("node:fs/promises")');
	});

	test("the entries load with no process.getBuiltinModule, as on a Worker (#331)", async () => {
		const process = globalThis.process as { getBuiltinModule?: unknown };
		const saved = process.getBuiltinModule;
		process.getBuiltinModule = undefined;
		try {
			const std = await import(`../src/std.ts?worker=${Date.now()}`);
			expect(typeof std.s3Storage).toBe("function");
			expect(typeof std.localStorage).toBe("function");
			// localStorage needs node:fs, so it fails when used, not when made.
			const storage = std.localStorage({ directory: "x" });
			const error = await storage.exists("a").catch((e: unknown) => e);
			expect((error as { name: string }).name).toBe("StorageTransportFailed");
		} finally {
			process.getBuiltinModule = saved;
		}
	});
});
