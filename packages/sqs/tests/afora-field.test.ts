import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { queues } from "../src/index";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#488)', () => {
	expect(JSON.parse(read("packages/sqs/package.json")).afora).toEqual({
		queues: JSON.parse(JSON.stringify(queues)),
	});
});

test("the package is documented, built, tested and released with the others (#488)", () => {
	expect(read("docs/nav.json")).toContain("packages/sqs/README.md");
	expect(read("scripts/release-setup.sh")).toContain("packages/sqs");
	expect(read(".github/workflows/release.yml")).toContain("packages/sqs");
	const ci = read(".github/workflows/ci.yml");
	expect(ci).toContain("bun run --cwd packages/sqs typecheck");
	expect(ci).toContain("bun run test:sqs");
	expect(ci).toContain("bun run --cwd packages/sqs build");
	expect(ci).toContain("SQS_INTEGRATION");
	expect(JSON.parse(read("package.json")).scripts["build:packages"]).toContain(
		"packages/sqs build",
	);
});

test("no module imports a runtime module, nor an AWS SDK (#488)", () => {
	const src = join(root, "packages/sqs/src");
	const files = readdirSync(src);
	expect(files.length).toBeGreaterThan(3);
	for (const file of files) {
		const code = readFileSync(join(src, file), "utf8");
		for (const [, from] of code.matchAll(/from "([^"]+)"/g)) {
			expect(from).toMatch(/^(\.\/|@afora\/core(\/experimental)?$)/);
		}
		expect(code).not.toMatch(/\bBuffer\b|\bBun\.|node:/);
	}
});
