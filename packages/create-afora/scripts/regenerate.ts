/**
 * Writes again the generated code each template commits: src/domain/ (by
 * `afora generate`) and, for drizzle, the migration of drizzle/ (by
 * `drizzle-kit generate`). Run it after a change of a spec or of
 * @afora/codegen, once the packages are built (`bun run build:packages` at
 * the root); tests/templates.test.ts fails while the committed code differs
 * from what the spec gives.
 *
 *   bun run --cwd packages/create-afora regenerate [template...]
 */
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { TEMPLATE_NAMES, TEMPLATES_DIR } from "../src/templates";
import { packWorkspace, projectOf, sh, tempDir } from "./project";

const names = process.argv.slice(2);
const templates = names.length > 0 ? names : TEMPLATE_NAMES;
const packs = await tempDir("packs");
const tarballs = packWorkspace(packs);

for (const template of templates) {
	if (!TEMPLATE_NAMES.includes(template))
		throw new Error(`Unknown template ${template}.`);
	const dir = await projectOf(template, await tempDir(template), tarballs);
	const generated = ["src/domain"];
	await rm(join(dir, "src/domain"), { recursive: true, force: true });
	const generate = sh(["bun", "run", "generate"], dir);
	if (generate.code !== 0) throw new Error(generate.output);
	if (template === "drizzle") {
		generated.push("drizzle");
		await rm(join(dir, "drizzle"), { recursive: true, force: true });
		const kit = sh(["bunx", "drizzle-kit", "generate", "--name", "init"], dir);
		if (kit.code !== 0) throw new Error(kit.output);
	}
	for (const path of generated) {
		const to = join(TEMPLATES_DIR, template, path);
		await rm(to, { recursive: true, force: true });
		await cp(join(dir, path), to, { recursive: true });
		console.log(`wrote templates/${template}/${path}`);
	}
}
