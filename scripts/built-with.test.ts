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
	/** The lines of the entry that are not a field. */
	readonly other: readonly string[];
}

const OWN = "Run by the project";
const FIELD = /^- \*\*(.+?):\*\* *(.+)$/;

/** The text of a section, from its `##` heading to the next one. */
const sectionOf = (page: string, section: "Applications" | "Archive") =>
	page.split(`\n## ${section}\n`)[1]?.split(/\n## (?!#)/)[0] ?? "";

/** The `###` entries under `## Applications` or `## Archive`. */
function entriesOf(page: string, section: "Applications" | "Archive"): Entry[] {
	return sectionOf(page, section)
		.split(/^### /m)
		.slice(1)
		.map((block) => {
			const [name = "", ...lines] = block.split("\n");
			const fields = new Map<string, string>();
			const other: string[] = [];
			for (const line of lines.filter((text) => text.trim() !== "")) {
				const [, field, value] = FIELD.exec(line) ?? [];
				if (field && value && !fields.has(field)) {
					fields.set(field, value.trim());
				} else other.push(line);
			}
			return { name: name.trim(), fields, other };
		});
}

/** A day that exists and is not after `now`. */
const isPast = (value: string, now: Date) => {
	const time = Date.parse(value);
	return (
		/^\d{4}-\d{2}-\d{2}$/.test(value) &&
		!Number.isNaN(time) &&
		new Date(time).toISOString().startsWith(value) &&
		time <= now.getTime()
	);
};

/** A link, an image or HTML, which a field does not take. */
const MARKUP = /[<>[\]]|:\/\/|\bwww\.|\b(javascript|data|mailto):/i;
/** A name: plain text, or one link over `https`. */
const NAME = /^([^<>[\]!:]+|\[[^<>[\]!:]+\]\(https:\/\/[^\s()<>[\]]+\))$/;

/** What is wrong with an entry; empty when it can be listed. */
function problemsOf({ name, fields, other }: Entry, now: Date): string[] {
	const problems = FIELDS.filter((field) => !fields.has(field)).map(
		(field) => `${name}: no "${field}"`,
	);
	if (!NAME.test(name) || /\bwww\./i.test(name.split("](")[0] ?? "")) {
		problems.push(`${name}: the name is plain text or one https link`);
	}
	for (const line of other) {
		problems.push(`${name}: "${line}" is not a field`);
	}
	for (const [field, value] of fields) {
		if (field !== OWN && !FIELDS.includes(field)) {
			problems.push(`${name}: "${field}" is not a field`);
		}
		if (MARKUP.test(value) || !/[\p{L}\p{N}]/u.test(value)) {
			problems.push(`${name}: "${field}" is not plain text`);
		}
	}
	for (const field of ["Listed", "Confirmed"]) {
		const value = fields.get(field);
		if (value !== undefined && !isPast(value, now)) {
			problems.push(`${name}: "${field}" is not a past day, YYYY-MM-DD`);
		}
	}
	const since = fields.get("In use since");
	if (since !== undefined && !isPast(`${since}-01`, now)) {
		problems.push(`${name}: "In use since" is not a past month, YYYY-MM`);
	}
	const by = fields.get("Listed by");
	if (by !== undefined && !/^@[A-Za-z0-9-]+$/.test(by)) {
		problems.push(`${name}: "Listed by" is not a handle`);
	}
	const own = fields.get(OWN);
	if (own !== undefined && own !== "yes") {
		problems.push(`${name}: "${OWN}" is "yes" or left out`);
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

### [Example](https://example.com)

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
/** A day after the dates of `ENTRY`, so that its tests do not depend on today. */
const LATER = new Date("2027-03-01");

const problemsIn = (page: string) =>
	entriesOf(page, "Applications").flatMap((entry) => problemsOf(entry, LATER));

test("every listed entry has its dates and who consented (#700)", () => {
	const page = read(PAGE);
	const listed = entriesOf(page, "Applications");
	const all = [...listed, ...entriesOf(page, "Archive")];
	expect(all.flatMap((entry) => problemsOf(entry, new Date()))).toEqual([]);
	// nothing is listed outside an entry
	const before = sectionOf(page, "Applications").split(/^### /m)[0]?.trim();
	expect(before).toBe(listed.length === 0 ? EMPTY : "");
	expect(problemsIn(ENTRY)).toEqual([]);
	// A warning, not a failure: a test that fails by the calendar breaks unrelated changes.
	for (const name of staleOf(listed, new Date())) {
		console.log(
			`::warning file=${PAGE}::${name} was confirmed more than 12 months ago: confirm it or move it to the archive`,
		);
	}
});

test("an entry is plain text with one https link (#700)", () => {
	const probe = ENTRY.replace("(https://example.com)", "(javascript:alert(1))")
		.replace("takes orders.", "![t](https://tracker.example/p.png)")
		.replace('"It runs."', '<img src="https://tracker.example/p.png">')
		.replace("its maintainer", ".")
		.replace("**Listed:** 2027-02-01", "**Listed:** 2027-02-31")
		.replace("2027-01\n", "2099-12\n")
		.replace(
			"## Archive",
			"![logo](https://tracker.example/l.png)\n\n## Archive",
		);
	const found = problemsIn(probe).join("\n");
	for (const part of [
		"the name is plain text or one https link",
		'"What it does" is not plain text',
		'"From who runs it" is not plain text',
		'"Confirmed with" is not plain text',
		'"Listed" is not a past day',
		'"In use since" is not a past month',
		'"![logo](https://tracker.example/l.png)" is not a field',
	]) {
		expect(found).toContain(part);
	}
});

test("an own application is marked (#700)", () => {
	const [own] = entriesOf(ENTRY, "Applications");
	expect(own?.fields.get(OWN)).toBe("yes");
	// the mark is the one of the entry, not a mention elsewhere on the page
	const unmarked = `- **${OWN}:** yes\n${ENTRY.replace(`- **${OWN}:** yes\n`, "")}`;
	const [other] = entriesOf(unmarked, "Applications");
	expect(other?.fields.has(OWN)).toBe(false);
	const partly = ENTRY.replace(`**${OWN}:** yes`, `**${OWN}:** partly`);
	expect(problemsIn(partly)).toHaveLength(1);
});

test("an entry without a date is refused (#700)", () => {
	const undated = ENTRY.replace("- **Confirmed:** 2027-02-01\n", "");
	expect(problemsIn(undated)).toEqual([
		'[Example](https://example.com): no "Confirmed"',
	]);
	const entries = entriesOf(ENTRY, "Applications");
	expect(staleOf(entries, new Date("2028-02-01"))).toEqual([]);
	expect(staleOf(entries, new Date("2028-02-02"))).toEqual([
		"[Example](https://example.com)",
	]);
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
