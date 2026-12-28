/**
 * Writes the `"afora"` field of the package.json of each first-party package
 * that exports catalog entries (#318), from the arrays it exports, so the
 * field codegen discovers and the arrays a flag module re-exports are the
 * same. `bun scripts/afora-fields.ts --check` writes nothing and fails when a
 * field differs; each package also has a test asserting the equality.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The packages with a catalog, and the modules that export its arrays. */
export const CATALOG_PACKAGES: Readonly<Record<string, string | string[]>> = {
	drizzle: "src/index.ts",
	dynamodb: "src/index.ts",
	hono: "src/index.ts",
	fastify: "src/index.ts",
	express: "src/index.ts",
	elysia: "src/index.ts",
	ws: "src/index.ts",
	mcp: "src/index.ts",
	payments: ["src/std.ts", "src/plans.ts"],
	store: "src/index.ts",
	content: "src/index.ts",
	mail: "src/smtp.ts",
	notifications: "src/index.ts",
	storage: "src/std.ts",
	sqs: "src/index.ts",
	cache: "src/std.ts",
	ai: ["src/index.ts", "src/anthropic.ts", "src/openrouter.ts", "src/chat.ts"],
	"embed-local": "src/std.ts",
	"vector-sqlite": "src/std.ts",
	rag: "src/domain.ts",
};

const KEYS = [
	"providers",
	"stages",
	"policies",
	"services",
	"formulas",
	"queues",
] as const;

/** The `"afora"` field of a package: the catalog arrays its module exports. */
export async function fieldOf(
	dir: string,
): Promise<Record<string, readonly unknown[]>> {
	const field: Record<string, readonly unknown[]> = {};
	for (const file of [CATALOG_PACKAGES[dir] ?? []].flat()) {
		const module = (await import(join(root, "packages", dir, file))) as Record<
			string,
			unknown
		>;
		for (const key of KEYS) {
			const value = module[key];
			// Two modules of a package may each export their own of a kind.
			if (Array.isArray(value)) field[key] = [...(field[key] ?? []), ...value];
		}
	}
	return field;
}

if (import.meta.main) {
	const check = process.argv.includes("--check");
	let stale = 0;
	for (const dir of Object.keys(CATALOG_PACKAGES)) {
		const path = join(root, "packages", dir, "package.json");
		const text = readFileSync(path, "utf8");
		const manifest = JSON.parse(text);
		const field = await fieldOf(dir);
		if (JSON.stringify(manifest.afora) === JSON.stringify(field)) continue;
		stale++;
		if (check) {
			console.error(`packages/${dir}/package.json: "afora" differs`);
			continue;
		}
		// Placed after "engines", where a reader looks for what the package needs.
		const next: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(manifest)) {
			if (key === "afora") continue;
			next[key] = value;
			if (key === "engines") next.afora = field;
		}
		if (!("afora" in next)) next.afora = field;
		writeFileSync(path, `${JSON.stringify(next, null, "\t")}\n`);
		console.log(`wrote packages/${dir}/package.json`);
	}
	if (check && stale > 0) process.exit(1);
}
