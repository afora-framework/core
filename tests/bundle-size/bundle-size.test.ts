/**
 * What the smallest useful afora entry weighs in a browser bundle, and what
 * it must not drag in. Issue #235: `blueprintOf` with `ctx.string` took
 * TypeBox's meta-schemas, `slugify` and the URI/IDNA formats into the bundle,
 * though nothing there uses them; the heavy members of `Std` load lazily.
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

/** Gzipped bytes the entry may weigh: the limit of `afora-blueprint` in `bench/guard.limits.ts`. */
const LIMIT = 45_000;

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
		const inputs = Object.keys(
			(built.metafile as { inputs: Record<string, unknown> }).inputs,
		);
		return { gzip: gzipSync(code).length, inputs };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const built = await bundle();

test("blueprintOf with ctx.string bundles under 45 kB gzipped (#235)", () => {
	console.log(`blueprintOf entry: ${built.gzip} B gzipped`);
	expect(built.gzip).toBeLessThan(LIMIT);
});

test("the bundle does not include TypeBox's meta-schemas (#235)", () => {
	expect(built.inputs.filter((file) => /schema\/meta/.test(file))).toEqual([]);
});

test("the bundle does not include slugify (#235)", () => {
	expect(built.inputs.filter((file) => /slugify/.test(file))).toEqual([]);
});

test("the bundle does not include the URI and IDNA formats (#235)", () => {
	expect(
		built.inputs.filter((file) =>
			/format[\\/](idna[\\/]|uri\.|uri_reference\.)/.test(file),
		),
	).toEqual([]);
});
