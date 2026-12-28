import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

test("declares no install script, and sqlite-vec as an optional peer (#398)", () => {
	const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
	for (const script of ["preinstall", "install", "postinstall", "prepare"]) {
		expect(manifest.scripts[script]).toBeUndefined();
	}
	expect(manifest.dependencies).toBeUndefined();
	expect(manifest.peerDependenciesMeta["sqlite-vec"]).toEqual({
		optional: true,
	});
});

test("loads the driver and the extension only when a store is used (#398)", () => {
	for (const file of readdirSync(join(ROOT, "src"))) {
		const code = readFileSync(join(ROOT, "src", file), "utf8");
		expect(code).not.toMatch(
			/^import (?!type).*["'](sqlite-vec|bun:sqlite|node:sqlite)["']/m,
		);
	}
});
