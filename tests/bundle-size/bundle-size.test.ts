/**
 * What the smallest useful afora entry weighs in a browser bundle, and what
 * it must not drag in. Issue #235: `blueprintOf` with `ctx.string` took
 * TypeBox's six meta-schemas and `slugify` into the bundle. `Slug` now makes
 * its slugs itself (the same as slugify), and `ctx.schema` and `jsonOf` hold
 * the one meta-schema they check against (draft 2020-12), so afora's own
 * modules add no byte of `slugify` or of TypeBox's `schema/meta`.
 *
 * What TypeBox reaches by itself stays: every compiled validator imports
 * `schema/index` (which re-exports `schema/meta`, tree-shaken to 0 bytes)
 * and the format registry, which registers all its formats when it loads,
 * the URI and IDNA ones included (about 10 kB minified). An entry of only
 * `typebox/compile` and one `Type.Object` lists the same modules in its
 * metafile, so the tests read the bytes each module puts in the output
 * (`bytesInOutput`), not whether the metafile lists it.
 *
 * Reads `dist/`: run it with `bun run build && bun test ./tests/bundle-size`
 * (the root of `bun test` is `src`, so the path is given).
 */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const root = join(import.meta.dir, "../..");
const dist = join(root, "dist/index.js");
if (!existsSync(dist))
	throw new Error("dist/ is missing: run `bun run build`.");

/**
 * Gzipped bytes the entry may weigh: the limit of `afora-blueprint` in
 * `bench/guard.limits.ts`; this bundle of `dist/` measured 57.7 kB (December
 * 2026), the bench one of `src/` 57.4 kB.
 */
const LIMIT = 58_500;

/**
 * Minified bytes of TypeBox's URI and IDNA formats, which its format
 * registry takes into any bundle that compiles a schema (a known limit,
 * measured with TypeBox 1.4.7): they may not grow from what afora does.
 */
const FORMATS_LIMIT = 10_146;

const ENTRY = `import { blueprintOf } from ${JSON.stringify(dist)};
const B = blueprintOf((ctx) => ({ name: ctx.string }));
console.log(B.safeParse({ name: "a" }));
`;

async function bundle() {
	const dir = mkdtempSync(join(tmpdir(), "afora-bundle-"));
	try {
		const entry = join(dir, "entry.ts");
		writeFileSync(entry, ENTRY);
		const built = await Bun.build({
			entrypoints: [entry],
			target: "browser",
			minify: true,
			define: { "process.env.NODE_ENV": '"production"' },
			metafile: true,
		});
		if (!built.success) throw new Error(built.logs.join("\n"));
		const code = new Uint8Array(
			(await built.outputs[0]?.arrayBuffer()) as ArrayBuffer,
		);
		const outputs = Object.values(
			(
				built.metafile as {
					outputs: Record<
						string,
						{ inputs: Record<string, { bytesInOutput: number }> }
					>;
				}
			).outputs,
		);
		/** The minified bytes of the modules whose path matches `pattern`. */
		const bytesOf = (pattern: RegExp) => {
			let bytes = 0;
			for (const output of outputs) {
				for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
					if (pattern.test(file)) bytes += bytesInOutput;
				}
			}
			return bytes;
		};
		return { gzip: gzipSync(code).length, bytesOf };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const built = await bundle();

test("blueprintOf with ctx.string bundles under 58.5 kB gzipped (#235)", () => {
	console.log(`blueprintOf entry: ${built.gzip} B gzipped`);
	expect(built.gzip).toBeLessThan(LIMIT);
});

test("the bundle has no byte of TypeBox's meta-schemas (#235)", () => {
	expect(built.bytesOf(/schema[\\/]meta[\\/]/)).toBe(0);
});

test("the bundle has no byte of slugify (#235)", () => {
	expect(built.bytesOf(/slugify/)).toBe(0);
});

test("the URI and IDNA formats TypeBox registers do not grow (#235, known limit)", () => {
	expect(
		built.bytesOf(/format[\\/](idna[\\/]|uri\.|uri_reference\.)/),
	).toBeLessThanOrEqual(FORMATS_LIMIT);
});
