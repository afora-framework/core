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
import { TEMPLATE_NAMES, TEMPLATES, TEMPLATES_DIR } from "../src/templates";
import { filesUnder, packWorkspace, projectOf, sh, tempDir } from "./project";

const names = process.argv.slice(2);
const templates = names.length > 0 ? names : TEMPLATE_NAMES;
const packs = await tempDir("packs");
const tarballs = packWorkspace(packs);

for (const template of templates) {
	if (!TEMPLATE_NAMES.includes(template))
		throw new Error(`Unknown template ${template}.`);
	const databases =
		TEMPLATES.find((each) => each.name === template)?.databases ?? [];
	// The template's own files, then those of each database copied over it.
	for (const [index, database] of [
		undefined,
		...databases.slice(1),
	].entries()) {
		const made = database ? `${template}-${database.name}` : template;
		const dir = await projectOf(
			template,
			await tempDir(made),
			tarballs,
			"app",
			index === 0 ? [] : ["--database", database?.name as string],
		);
		const generated = ["src/domain"];
		await rm(join(dir, "src/domain"), { recursive: true, force: true });
		const generate = sh(["bun", "run", "generate"], dir);
		if (generate.code !== 0) throw new Error(generate.output);
		if (template === "drizzle") {
			generated.push("drizzle");
			await rm(join(dir, "drizzle"), { recursive: true, force: true });
			const kit = sh(
				["bunx", "drizzle-kit", "generate", "--name", "init"],
				dir,
			);
			if (kit.code !== 0) throw new Error(kit.output);
		}
		for (const path of generated) {
			// Only what differs is kept beside the template it is copied over.
			const files = await filesUnder(join(dir, path));
			const to = join(TEMPLATES_DIR, made, path);
			await rm(to, { recursive: true, force: true });
			for (const file of files) {
				const same =
					database !== undefined &&
					path === "src/domain" &&
					(await Bun.file(join(dir, path, file)).text()) ===
						(await Bun.file(join(TEMPLATES_DIR, template, path, file))
							.text()
							.catch(() => undefined));
				if (!same) await cp(join(dir, path, file), join(to, file));
			}
			console.log(`wrote templates/${made}/${path}`);
		}
	}
}
