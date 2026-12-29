import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** A proof of the page: a link to a test file, and the name of one test in it. */
const PROOF = /\]\(\.\.\/([^)\s]+\.test\.ts)\) “([^”]+)”/g;

/** Every link to a test file, cited as a proof or not. */
const LINK = /\]\(\.\.\/[^)\s]+\.test\.ts\)/g;

/** Whether `source` runs a test of this name: not a skipped, todo or commented one. */
function runs(source: string, name: string): boolean {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(
		`^[\\t ]*(?:test|it)\\(\\s*(["'\`])${escaped}\\1`,
		"m",
	).test(source.replace(/^[\t ]*\/\*[\s\S]*?\*\//gm, ""));
}

describe("docs/security.md", () => {
	test("has a row for each risk of the OWASP API Security Top 10, each with a test that exists (#277)", async () => {
		const page = await Bun.file(join(root, "docs/security.md")).text();
		const rows = page.split("\n").filter((line) => /^\| API\d+ /.test(line));
		expect(rows.map((row) => row.split(" ")[1])).toEqual(
			Array.from({ length: 10 }, (_, index) => `API${index + 1}`),
		);
		for (const row of rows) {
			const proofs = [...row.matchAll(PROOF)];
			expect(proofs.length, row.slice(0, 60)).toBe(
				[...row.matchAll(LINK)].length,
			);
			expect(proofs.length, row.slice(0, 60)).toBeGreaterThan(0);
			for (const [, path, name] of proofs) {
				const source = await Bun.file(join(root, path as string)).text();
				expect(runs(source, name as string), `${path}: ${name}`).toBe(true);
			}
		}
	});

	test("a skipped, todo or commented test is no proof (#277)", () => {
		expect(runs('\ttest("a", () => {});', "a")).toBe(true);
		expect(runs('\tit(\n\t\t"a (b)",\n', "a (b)")).toBe(true);
		for (const source of [
			'test.skip("a", () => {});',
			'test.todo("a");',
			'// test("a", () => {});',
			'/*\ntest("a", () => {});\n*/',
			'const name = "a";',
		]) {
			expect(runs(source, "a"), source).toBe(false);
		}
	});
});
