import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The directories of `examples/` that hold a `package.json`. */
export const exampleDirs = (examples = join(root, "examples")): string[] =>
	readdirSync(examples, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => existsSync(join(examples, name, "package.json")))
		.sort();

/** The examples with no row in the index: a row links to `<name>/README.md`. */
export const missingFromIndex = (names: string[], index: string): string[] =>
	names.filter((name) => !index.includes(`](${name}/README.md)`));

test("every example with a package.json is a row of examples/README.md (#333)", () => {
	const index = readFileSync(join(root, "examples/README.md"), "utf8");

	expect(missingFromIndex(exampleDirs(), index)).toEqual([]);
});

test("every example in the index has a README of its own (#333)", () => {
	for (const name of exampleDirs())
		expect(existsSync(join(root, "examples", name, "README.md"))).toBe(true);
});

test("the check names the example that has no row (#333)", () => {
	const index = "| [blog](blog/README.md) | a |";

	expect(missingFromIndex(["blog", "lambda-deploy"], index)).toEqual([
		"lambda-deploy",
	]);
});
