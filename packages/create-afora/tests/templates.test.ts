/**
 * Each template as a user gets it: made by create-afora in a temporary
 * directory and installed, with the @afora/* packages of this repository
 * packed from their builds (run `bun run build:packages` at the root first),
 * the rest from the registry. Then `check` (afora check and afora generate
 * --check), `generate` (the generated files must equal the committed ones),
 * the type check, the tests of the template on Bun, and a smoke of the
 * project built for Node, run by the `node` on the PATH (22 in CI).
 *
 * The dynamodb template's own tests need DynamoDB Local: they run when
 * DYNAMODB_ENDPOINT is set (as in CI), and are skipped otherwise.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	filesUnder,
	packWorkspace,
	projectOf,
	sh,
	tempDir,
} from "../scripts/project";
import { TEMPLATE_NAMES, TEMPLATES_DIR } from "../src/templates";

const MINUTE = 60_000;

/** What each template generates and commits, besides src/domain/. */
const GENERATED: Readonly<Record<string, readonly string[]>> = {
	memory: ["src/domain"],
	drizzle: ["src/domain", "drizzle"],
	dynamodb: ["src/domain"],
};

/** The templates whose code runs on Node: drizzle opens bun:sqlite. */
const ON_NODE = new Set(["memory", "dynamodb"]);

/** Imports the application, starts it, reads its OpenAPI document and sends an invalid body. */
const SMOKE = `import { App } from "./src/domain/index.ts";

await App.start();
const api = App.outputs.Api.build();
const docs = await api.request("/openapi.json");
const invalid = await api.request("/api/users", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ name: "Ana", email: "nope" }),
});
await App.stop();
if (docs.status !== 200 || invalid.status !== 400) {
	console.error(\`unexpected statuses: \${docs.status} \${invalid.status}\`);
	process.exit(1);
}
console.log(\`ok on node \${process.version}\`);
`;

let tarballs: Record<string, string>;
beforeAll(async () => {
	tarballs = packWorkspace(await tempDir("packs"));
}, 2 * MINUTE);

const expectOk = (result: { code: number; output: string }) => {
	if (result.code !== 0) throw new Error(result.output);
	return result.output;
};

describe.each(TEMPLATE_NAMES)("the template %s", (template) => {
	let dir: string;
	beforeAll(async () => {
		dir = await projectOf(template, await tempDir(template), tarballs);
	}, 5 * MINUTE);

	test(
		`check, then generate: the generated files equal the committed ones (#320)`,
		async () => {
			expect(expectOk(sh(["bun", "run", "check"], dir))).toContain("is valid.");
			expect(expectOk(sh(["bun", "run", "generate"], dir))).toContain(
				"Everything is up to date.",
			);
			for (const path of GENERATED[template] ?? []) {
				const committed = await filesUnder(join(TEMPLATES_DIR, template, path));
				expect(committed.length, path).toBeGreaterThan(0);
				expect(await filesUnder(join(dir, path)), path).toEqual(committed);
				for (const file of committed)
					expect(await readFile(join(dir, path, file), "utf8"), file).toBe(
						await readFile(join(TEMPLATES_DIR, template, path, file), "utf8"),
					);
			}
			if (template === "drizzle") {
				// drizzle-kit finds no change of the tables: the migration is up to date.
				expect(
					expectOk(sh(["bunx", "drizzle-kit", "generate"], dir)),
				).toContain("No schema changes");
				expect(await filesUnder(join(dir, "drizzle"))).toEqual(
					await filesUnder(join(TEMPLATES_DIR, template, "drizzle")),
				);
			}
		},
		2 * MINUTE,
	);

	test(
		"the project type-checks",
		() => {
			expectOk(sh(["bun", "run", "typecheck"], dir));
		},
		MINUTE,
	);

	const needsDynamo = template === "dynamodb" && !process.env.DYNAMODB_ENDPOINT;
	test.skipIf(needsDynamo)(
		"its tests pass on Bun (#320)",
		() => {
			const output = expectOk(sh(["bun", "run", "test"], dir));
			expect(output).toContain(" 0 fail");
		},
		2 * MINUTE,
	);

	test.skipIf(!ON_NODE.has(template))(
		"its application, built for Node, starts and serves on Node (#320)",
		async () => {
			await writeFile(join(dir, "smoke.ts"), SMOKE);
			expectOk(
				sh(
					[
						"bun",
						"build",
						"smoke.ts",
						"--target",
						"node",
						"--outfile",
						"dist/smoke.mjs",
					],
					dir,
				),
			);
			expect(expectOk(sh(["node", "dist/smoke.mjs"], dir))).toContain(
				"ok on node v",
			);
		},
		2 * MINUTE,
	);
});
