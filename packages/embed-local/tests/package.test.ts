import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

test("declares no install script, and the model runtime as an optional peer (#398)", () => {
	const manifest = JSON.parse(read("package.json"));
	for (const script of ["preinstall", "install", "postinstall", "prepare"]) {
		expect(manifest.scripts[script]).toBeUndefined();
	}
	expect(manifest.dependencies).toBeUndefined();
	expect(manifest.peerDependenciesMeta["@huggingface/transformers"]).toEqual({
		optional: true,
	});
});

test("loads the model runtime only when a model is used (#398)", () => {
	for (const file of readdirSync(join(ROOT, "src"))) {
		expect(read(`src/${file}`)).not.toMatch(
			/^import (?!type).*["']@huggingface\//m,
		);
	}
});
