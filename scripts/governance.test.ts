import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const governance = read("GOVERNANCE.md");

/** The handles of the lines of `text`, without the `@`. */
const handles = (text: string) =>
	[...text.matchAll(/(?<=^|[\s`])@([A-Za-z0-9-]+)(?![\w/-])/gm)].map(
		(match) => match[1] as string,
	);

/** The fronts of 27.2; a later one with no row has the lead as owner. */
const FRONTS = [
	"agent-cost",
	"ai-rag",
	"steps",
	"events",
	"files-cache",
	"tenants",
	"security",
	"spec",
	"adoption",
];

test("every 27.2 front has an owner or an open call (#701)", () => {
	for (const front of FRONTS) {
		const owner = governance
			.split("\n")
			.find((line) => line.startsWith(`| \`${front}\` |`))
			?.split("|")[2];
		expect(owner, front).toMatch(/@[A-Za-z0-9-]+|open/);
	}
});

test("every CODEOWNERS handle is a maintainer or owner of GOVERNANCE.md (#701)", () => {
	const named = new Set(
		governance
			.split("\n")
			.filter(
				(line) => line.startsWith("Maintainers:") || line.startsWith("| `"),
			)
			.flatMap(handles),
	);
	const rules = read(".github/CODEOWNERS")
		.split("\n")
		.filter((line) => line && !line.startsWith("#"));
	expect(rules.length).toBeGreaterThan(0);
	for (const rule of rules) {
		const owners = handles(rule);
		expect(owners.length, rule).toBeGreaterThan(0);
		for (const owner of owners) expect(named, rule).toContain(owner);
	}
});

test("CONTRIBUTING links the path (#701)", () => {
	expect(read("CONTRIBUTING.md")).toContain(
		"(GOVERNANCE.md#becoming-an-owner-or-a-maintainer)",
	);
});
