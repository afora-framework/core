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
 * Reads `dist/`: run it with `bun run test:bundle`, which builds first. In CI
 * it runs after `test:api`, over the same build.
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
 * 2026), the bench one of `src/` 57.4 kB. Since `Property.with` brings a demo
 * value within its new constraints (#381) and `Url` checks public hosts (#275)
 * it measures 59.8 kB.
 */
const LIMIT = 60_500;

/**
 * Minified bytes of TypeBox's URI and IDNA formats, which its format
 * registry takes into any bundle that compiles a schema (a known limit,
 * measured with TypeBox 1.4.7): they may not grow from what afora does.
 */
const FORMATS_LIMIT = 10_146;

/**
 * Gzipped bytes `@afora/core/steps` may weigh by itself: the step engine
 * (`@esteira/core`) and what a step runs on. It measured 28.3 kB in beta 2 and
 * 30.6 kB in beta 3, with expressions, `when`, `cases`, `each`, `catch` and
 * `retry` (December 2026). In beta 4, with `increment`, `patch`, `include`,
 * views, `try` and `service`, it measures 32.8 kB. In beta 5, with the check
 * of what a reference gives to a `where` (#659, #661), it measured 33.9 kB, and
 * 34.1 kB with the three steps that write many rows (#664): what checks them
 * is not in it, only what runs them, which shares the reading of `where`.
 * With the check of the keys a `find` orders by (27.1.0-rc.4) it measures
 * 34.5 kB.
 */
const STEPS_LIMIT = 34_600;

/** The smallest application with a command and no steps. */
const APPLICATION = `import { applicationOf, blueprintOf, commandOf, useCaseOf } from ${JSON.stringify(dist)};
const Name = blueprintOf((ctx) => ({ name: ctx.string }));
class Greet extends useCaseOf({ name: "Greet", blueprint: Name, response: Name }) {
	async execute() { return this.input; }
}
const Greetings = commandOf({ name: "Greetings", useCases: { greet: Greet } });
const app = applicationOf({ name: "app", useCases: { Greet }, commands: { Greetings } });
console.log(await app.commands.Greetings.run("greet", { name: "a" }));
`;

const STEPS = `export { stepsOf } from ${JSON.stringify(join(root, "dist/steps.js"))};
`;

const ENTRY = `import { blueprintOf } from ${JSON.stringify(dist)};
const B = blueprintOf((ctx) => ({ name: ctx.string }));
console.log(B.safeParse({ name: "a" }));
`;

async function bundle(source: string) {
	const dir = mkdtempSync(join(tmpdir(), "afora-bundle-"));
	try {
		const entry = join(dir, "entry.ts");
		writeFileSync(entry, source);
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

/** An application whose output a sink serves over HTTP, with no document of a site. */
const HTTP = `export { compileRoutes } from ${JSON.stringify(join(root, "dist/adapters.js"))};
export { outputOf } from ${JSON.stringify(dist)};
`;

const built = await bundle(ENTRY);
const http = await bundle(HTTP);
const sites = await bundle(
	`${HTTP}export { feed, sitemap } from ${JSON.stringify(join(root, "dist/experimental.js"))};
`,
);
const application = await bundle(APPLICATION);
const steps = await bundle(STEPS);

test("blueprintOf with ctx.string bundles under 60.5 kB gzipped (#235)", () => {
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

test("an application without steps has no byte of the step engine (#362)", () => {
	console.log(`application without steps: ${application.gzip} B gzipped`);
	expect(application.bytesOf(/@esteira|steps-engine/)).toBe(0);
});

test("@afora/core/steps by itself stays under its limit (#362)", () => {
	console.log(
		`@afora/core/steps: ${steps.gzip} B gzipped, ${steps.bytesOf(/@esteira/)} B of it minified are the engine`,
	);
	expect(steps.bytesOf(/@esteira/)).toBeGreaterThan(0);
	expect(steps.gzip).toBeLessThan(STEPS_LIMIT);
});

test("@afora/core/steps has no byte of TypeBox, of the parser or of the records (#362)", () => {
	// One import of a module that declares a property or a record is enough to
	// bring them all: what a step asks of an entity or a view is in a module
	// of its own (`entity/is-entity`, `view/definition`).
	expect(
		steps.bytesOf(
			/node_modules[\\/]typebox[\\/]|dist[\\/]core[\\/](parse|schema|property[\\/]property|record[\\/]abstract-record)/,
		),
	).toBe(0);
	// The same pattern finds them where they are.
	expect(built.bytesOf(/node_modules[\\/]typebox[\\/]/)).toBeGreaterThan(0);
	expect(
		built.bytesOf(
			/dist[\\/]core[\\/](parse|schema|property[\\/]property|record[\\/]abstract-record)/,
		),
	).toBeGreaterThan(0);
});

test("an HTTP output with no document has no byte of the sitemap or the feed (#679)", () => {
	console.log(`HTTP output with no document: ${http.gzip} B gzipped`);
	expect(
		http.bytesOf(/core[\\/]output[\\/](sitemap|feed|site-document)\./),
	).toBe(0);
	// The same pattern finds them where they are.
	expect(
		sites.bytesOf(/core[\\/]output[\\/](sitemap|feed|site-document)\./),
	).toBeGreaterThan(0);
});

test("the client entry bundles for the browser (#692)", async () => {
	const client = await bundle(
		`export * from ${JSON.stringify(join(root, "dist/client.js"))};
`,
	);
	expect(client.gzip).toBeGreaterThan(0);
});
