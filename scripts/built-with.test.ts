import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const PAGE = "docs/built-with.md";
const EMPTY = "No application is listed yet.";

const FIELDS = [
	"What it does",
	"Parts of afora",
	"In use since",
	"From who runs it",
	"Listed",
	"Confirmed",
	"Confirmed with",
	"Listed by",
];

interface Entry {
	readonly name: string;
	readonly fields: ReadonlyMap<string, string>;
}

/** The `###` entries under `## Applications` and `## Archive`. */
function entriesOf(page: string, section: "Applications" | "Archive"): Entry[] {
	const body = page.split(`\n## ${section}\n`)[1]?.split(/\n## (?!#)/)[0] ?? "";
	return body
		.split(/^### /m)
		.slice(1)
		.map((block) => ({
			name: (block.split("\n")[0] ?? "").trim(),
			fields: new Map(
				[...block.matchAll(/^- \*\*(.+?):\*\* *(.+)$/gm)].map((match) => [
					match[1] as string,
					(match[2] as string).trim(),
				]),
			),
		}));
}

const isDate = (value: string) =>
	/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

/** What is wrong with an entry; empty when it can be listed. */
function problemsOf({ name, fields }: Entry): string[] {
	const problems = FIELDS.filter((field) => !fields.has(field)).map(
		(field) => `${name}: no "${field}"`,
	);
	for (const field of ["Listed", "Confirmed"]) {
		const value = fields.get(field);
		if (value !== undefined && !isDate(value)) {
			problems.push(`${name}: "${field}" is not a date, YYYY-MM-DD`);
		}
	}
	const since = fields.get("In use since");
	if (since !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(since)) {
		problems.push(`${name}: "In use since" is not YYYY-MM`);
	}
	const by = fields.get("Listed by");
	if (by !== undefined && !/^@[A-Za-z0-9-]+$/.test(by)) {
		problems.push(`${name}: "Listed by" is not a handle`);
	}
	const own = fields.get("Run by the project");
	if (own !== undefined && own !== "yes") {
		problems.push(`${name}: "Run by the project" is "yes" or left out`);
	}
	return problems;
}

/** The names of the entries last confirmed more than a year before `now`. */
function staleOf(entries: readonly Entry[], now: Date): string[] {
	const limit = new Date(now);
	limit.setUTCFullYear(limit.getUTCFullYear() - 1);
	return entries
		.filter(
			(entry) =>
				Date.parse(entry.fields.get("Confirmed") ?? "") < limit.getTime(),
		)
		.map((entry) => entry.name);
}

const ENTRY = `
## Applications

### Example

- **What it does:** takes orders.
- **Parts of afora:** \`@afora/core\`, \`@afora/hono\`.
- **In use since:** 2027-01
- **From who runs it:** "It runs."
- **Listed:** 2027-02-01
- **Confirmed:** 2027-02-01
- **Confirmed with:** its maintainer
- **Listed by:** @someone
- **Run by the project:** yes

## Archive
`;

test("every listed entry has its dates and who consented (#700)", () => {
	const page = read(PAGE);
	const listed = entriesOf(page, "Applications");
	const all = [...listed, ...entriesOf(page, "Archive")];
	expect(all.flatMap(problemsOf)).toEqual([]);
	expect(page.includes(EMPTY)).toBe(listed.length === 0);
	expect(entriesOf(ENTRY, "Applications").flatMap(problemsOf)).toEqual([]);
	// A warning, not a failure: a test that fails by the calendar breaks unrelated changes.
	for (const name of staleOf(listed, new Date())) {
		console.log(
			`::warning file=${PAGE}::${name} was confirmed more than 12 months ago: confirm it or move it to the archive`,
		);
	}
});

test("an own application is marked (#700)", () => {
	expect(read(PAGE)).toContain("**Run by the project:** yes");
	const [own] = entriesOf(ENTRY, "Applications");
	expect(own?.fields.get("Run by the project")).toBe("yes");
	const other = ENTRY.replace(
		"**Run by the project:** yes",
		"**Run by the project:** partly",
	);
	expect(entriesOf(other, "Applications").flatMap(problemsOf)).toHaveLength(1);
});

test("an entry without a date is refused (#700)", () => {
	const undated = ENTRY.replace("- **Confirmed:** 2027-02-01\n", "");
	expect(entriesOf(undated, "Applications").flatMap(problemsOf)).toEqual([
		'Example: no "Confirmed"',
	]);
	const entries = entriesOf(ENTRY, "Applications");
	expect(staleOf(entries, new Date("2028-02-01"))).toEqual([]);
	expect(staleOf(entries, new Date("2028-02-02"))).toEqual(["Example"]);
});

test("the template asks for consent (#700)", () => {
	const template = read(".github/ISSUE_TEMPLATE/add_application.yml");
	expect(template).toContain("name: Add an application");
	expect(template).toContain("labels: [documentation]");
	expect(template).toContain("public as soon as the issue is opened");
	expect(template).not.toMatch(/label: .*e-?mail/i);
	const consent = template.split("id: consent")[1]?.split("id: case-note")[0];
	expect(consent).toContain("agree to it being listed");
	expect(consent).toContain("required: true");
	expect(template.split("id: case-note")[1]).not.toContain("required: true");
});
