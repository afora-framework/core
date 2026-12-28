import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => Bun.file(join(root, path)).text();

test("the package is documented, built, tested and released with the others (#398)", async () => {
	for (const file of [
		"scripts/release-setup.sh",
		".github/workflows/release.yml",
		"README.md",
		"docs/README.md",
		"docs/rag.md",
		"docs/nav.json",
	]) {
		expect(await read(file), file).toContain("packages/vector-sqlite");
	}
	const ci = await read(".github/workflows/ci.yml");
	expect(ci).toContain("bun run --cwd packages/vector-sqlite typecheck");
	expect(ci).toContain("bun run test:vector-sqlite");
	expect(ci).toContain("bun run --cwd packages/vector-sqlite build");
});
