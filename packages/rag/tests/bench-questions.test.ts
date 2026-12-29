/**
 * The questions of `bun run bench:rag` (#401). CI runs this, not the bench: it
 * keeps the set honest when a page is renamed or a heading changes.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");

interface Question {
	id: string;
	question: string;
	pages: string[];
	kind: "paraphrase" | "exact";
}

const { reviewed, questions } = JSON.parse(
	readFileSync(join(root, "bench/rag/questions.json"), "utf8"),
) as { reviewed: boolean; questions: Question[] };

/** Words that say nothing of what a question is about. */
const COMMON = new Set(
	`a about after again am an and are as at be been before being but by can could
	did do does each for from get gets had has have he her here him his how i if in
	instead into is it its itself just like me my no not now of off on one only or
	our out over per she should so some someone something still than that the their
	them then there these they this those to too two up us was we were what when
	where which while who why will with without would you your s t`.split(/\s+/),
);

/** Plural, `-ed` and `-ing` out: enough to compare two English words. */
function stemOf(word: string): string {
	return word
		.replace(/ies$/, "y")
		.replace(/(?<=\w{3})(ing|ed)$/, "")
		.replace(/(?<=\w{2})(?<!s)s$/, "")
		.replace(/(?<=\w{2})e$/, "")
		.replace(/([b-df-hj-np-tv-z])\1$/, "$1");
}

/** The content words of a text, `camelCase` split, as stems. */
function wordsOf(text: string): Set<string> {
	const words = text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/);
	return new Set(words.filter((word) => word && !COMMON.has(word)).map(stemOf));
}

/** The title and headings of a page; a `#` line of a code block is not one. */
function headingsOf(page: string): string {
	const text = readFileSync(join(root, page), "utf8");
	return text
		.replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm, "")
		.split("\n")
		.filter((line) => /^#{1,6} /.test(line))
		.join("\n");
}

describe("bench/rag/questions.json", () => {
	test("has 40 questions, 20 of each kind, with unique ids (#401)", () => {
		expect(typeof reviewed).toBe("boolean");
		expect(questions).toHaveLength(40);
		expect(new Set(questions.map((q) => q.id)).size).toBe(40);
		expect(new Set(questions.map((q) => q.question)).size).toBe(40);
		for (const kind of ["paraphrase", "exact"]) {
			expect(questions.filter((q) => q.kind === kind)).toHaveLength(20);
		}
	});

	test("expects pages of docs/ that exist, at least 25 of them (#401)", () => {
		const pages = new Set(questions.flatMap((q) => q.pages));
		expect(pages.size).toBeGreaterThanOrEqual(25);
		expect(questions.filter((q) => q.pages.length === 0)).toEqual([]);
		expect(
			[...pages].filter(
				(page) => !page.startsWith("docs/") || !existsSync(join(root, page)),
			),
		).toEqual([]);
	});

	test("a paraphrase shares no content word with the headings of its pages (#401)", () => {
		const shared = questions
			.filter((q) => q.kind === "paraphrase")
			.flatMap((q) => {
				const asked = wordsOf(q.question);
				return q.pages.flatMap((page) => {
					const headings = wordsOf(headingsOf(page));
					const words = [...asked].filter((word) => headings.has(word));
					return words.length ? [`${q.id} ${page}: ${words.join(", ")}`] : [];
				});
			});
		expect(shared).toEqual([]);
	});
});
