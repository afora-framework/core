import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** The text of one job of ci.yml, from its name to the next job. */
const job = (name: string) =>
	new RegExp(`^  ${name}:\\n((?: {4}.*\\n|\\n)+)`, "m").exec(
		read(".github/workflows/ci.yml"),
	)?.[1] ?? "";

test("setup installs and tests, and CI runs it on a clean clone (#702)", () => {
	const scripts = JSON.parse(read("package.json")).scripts;
	expect(scripts.setup).toBe("bun install --frozen-lockfile && bun test");
	for (const path of ["README.md", "CONTRIBUTING.md"]) {
		expect(read(path), path).toContain("cd core\nbun run setup");
	}
	const clean = job("clean-clone");
	expect(clean).toContain("actions/checkout@");
	expect(clean).toContain("bun-version: 1.4.4");
	expect(clean).toContain("no-cache: true");
	expect(clean).toContain("run: bun run setup");
	// a package's tests need the packages built: the job runs one, as a contributor would
	expect(clean).toContain("run: bun run build:packages");
	expect(clean).toContain("bun test --cwd packages/storage tests/key.test.ts");
});

test("the release notes name contributors (#702)", () => {
	const template =
		read("VERSIONING.md")
			.split("## Changelog template")[1]
			?.split("## Channels")[0] ?? "";
	expect(template).toContain("### Contributors");
	expect(read(".github/workflows/release.yml")).toContain("--generate-notes");
});
