import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threatModelIssues } from "./check-threat-model";

const root = join(import.meta.dir, "..");
const files: Record<string, string> = {
	"src/a.test.ts": 'test("it refuses", () => {});',
};
const read = (path: string) => files[path];
const readme = `## Why afora

| What usually breaks | What afora does |
| --- | --- |
| A thing breaks | Something wide. |

## Next
`;
const HEADER = `| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
`;
const cite = (title: string, path = "src/a.test.ts") =>
	`[\`a.test.ts\`](../${path}): "${title}"`;
const row = (proof: string, control = "none", id = "A thing breaks") =>
	`| ${id} | A claim. | ${proof} | ${control} | A gap. | Application |\n`;
const issues = (rows: string) =>
	threatModelIssues(HEADER + rows, readme, read).join("\n");

describe("check-threat-model", () => {
	test("a row with its proof, or marked unproven, passes (#698)", () => {
		expect(issues(row(cite("it refuses"), cite("it refuses")))).toBe("");
		expect(issues(row("not proven by a test here"))).toBe("");
	});

	test("a proof that names a missing test fails (#698)", () => {
		expect(issues(row(cite("it was renamed")))).toContain("it was renamed");
		expect(issues(row(cite("it refuses", "src/gone.test.ts")))).toContain(
			"src/gone.test.ts",
		);
		expect(issues(row(cite("it refuses"), cite("no control")))).toContain(
			"no control",
		);
		expect(issues(`${row(cite("it refuses"))}\n${cite("in prose")}`)).toContain(
			"in prose",
		);
	});

	test("a row with no proof that is not marked unproven fails (#698)", () => {
		expect(issues(row(""))).toContain("A thing breaks");
		expect(issues(row("it is tested"))).toContain("Proof");
		expect(issues(row(cite("it refuses"), "it is checked"))).toContain(
			"Negative control",
		);
		expect(
			issues(row("not proven by a test here", cite("it refuses"))),
		).toContain("Negative control");
		expect(issues("| A thing breaks | A claim. |\n")).toContain("six cells");
	});

	test('every row of README "Why afora" is in the page (#698)', () => {
		expect(issues(row(cite("it refuses"), "none", "H1"))).toContain(
			"A thing breaks",
		);
		const of = (path: string) => readFileSync(join(root, path), "utf8");
		expect(
			threatModelIssues(of("docs/threat-model.md"), of("README.md"), (path) => {
				try {
					return of(path);
				} catch {
					return undefined;
				}
			}),
		).toEqual([]);
	});
});
