import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => Bun.file(join(root, path)).text();

test("the package is built, tested, released and listed with the others (#370)", async () => {
	for (const file of [
		"scripts/release-setup.sh",
		".github/workflows/release.yml",
		"knip.json",
		"README.md",
		"docs/nav.json",
	]) {
		expect(await read(file), file).toContain("packages/ai");
	}
	const ci = await read(".github/workflows/ci.yml");
	expect(ci).toContain("bun run --cwd packages/ai typecheck");
	expect(ci).toContain("bun run test:ai");
	expect(ci).toContain("bun run --cwd packages/ai build");
	const scripts = (await Bun.file(join(root, "package.json")).json()).scripts;
	expect(scripts["build:packages"]).toContain("packages/ai build");
	expect(scripts["test:ai"]).toBe("bun test --cwd packages/ai");
});
