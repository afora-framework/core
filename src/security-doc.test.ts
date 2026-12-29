import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** A proof of the page: a link to a test file, and the name of one test in it. */
const PROOF = /\]\(\.\.\/([^)\s]+\.test\.ts)\) “([^”]+)”/g;

describe("docs/security.md", () => {
	test("has a row for each risk of the OWASP API Security Top 10, each with a test that exists (#277)", async () => {
		const page = await Bun.file(join(root, "docs/security.md")).text();
		const rows = page.split("\n").filter((line) => /^\| API\d+ /.test(line));
		expect(rows.map((row) => row.split(" ")[1])).toEqual(
			Array.from({ length: 10 }, (_, index) => `API${index + 1}`),
		);
		for (const row of rows) {
			const proofs = [...row.matchAll(PROOF)];
			expect(proofs.length, row.slice(0, 60)).toBeGreaterThan(0);
			for (const [, path, name] of proofs) {
				const source = await Bun.file(join(root, path as string)).text();
				expect(source, `${path}: ${name}`).toContain(`"${name}"`);
			}
		}
	});
});
