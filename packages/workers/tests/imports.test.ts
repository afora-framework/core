import { expect, test } from "bun:test";
import { join } from "node:path";

test("the bundle of the package has no node: import and no Buffer (#337)", async () => {
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, "..", "src", "index.ts")],
		target: "browser",
		format: "esm",
		// By name: the `paths` of the tsconfig would inline the source of the core.
		// A runtime module is kept too, or the bundler stubs it out of sight.
		external: ["@afora/core", "typebox", "node:*", "bun:*"],
	});
	const code = await (built.outputs[0] as Blob).text();
	// Every `import ... from "x"`, `export ... from "x"`, `import("x")` and
	// `require("x")` left in the bundle.
	const imported = [
		...code.matchAll(
			/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
		),
	].map((match) => match[1]);
	expect([...new Set(imported)]).toEqual(["@afora/core"]);
	expect(code).not.toMatch(/node:|bun:|\bBuffer\b|\bBun\./);
	expect(code).toContain("workerOf");
});
