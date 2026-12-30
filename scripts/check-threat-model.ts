/**
 * Holds docs/threat-model.md to its proofs: every test it cites is in the file
 * it names, every row of a claim table has its six cells, with a proof or "not
 * proven by a test here" and a negative control or "none", and every row of the
 * "Why afora" table of README.md has a row in the page. It reads titles: it
 * does not run the tests, and cannot tell what one asserts.
 *
 *   bun scripts/check-threat-model.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const UNPROVEN = "not proven by a test here";
/** `[name](../path): "title"`, the form of a proof. */
const CITATION = /\[[^\]]*\]\(\.\.\/([^)]+)\): "([^"]+)"/g;

const cellsOf = (line: string): string[] =>
	line
		.slice(1, -1)
		.split("|")
		.map((cell) => cell.trim());

/** The rows of each table whose header `wanted` takes, without the header. */
function rowsOf(
	markdown: string,
	wanted: (header: string[]) => boolean,
): string[][] {
	const rows: string[][] = [];
	let header: string[] | undefined;
	for (const line of markdown.split("\n")) {
		if (!line.startsWith("|")) header = undefined;
		else if (header === undefined) header = cellsOf(line);
		else if (wanted(header) && !/^[|:\- ]+$/.test(line))
			rows.push(cellsOf(line));
	}
	return rows;
}

const citationsOnly = (cell: string): boolean =>
	cell.split("<br>").every((part) => part.replace(CITATION, "x") === "x");

/** What is wrong in the page; `read` gives the text of a file of the repository. */
export function threatModelIssues(
	page: string,
	readme: string,
	read: (path: string) => string | undefined,
): string[] {
	const issues: string[] = [];
	for (const [, path = "", title = ""] of page.matchAll(CITATION)) {
		const source = read(path);
		if (source === undefined) issues.push(`${path} does not exist.`);
		else if (!source.includes(`"${title}"`))
			issues.push(`${path} has no test "${title}".`);
	}

	const claims = rowsOf(page, (header) => header.includes("Negative control"));
	for (const cells of claims) {
		const [name = "", , proof = "", control = ""] = cells;
		if (cells.length !== 6 || cells.includes("")) {
			issues.push(`Row "${name}" needs its six cells.`);
			continue;
		}
		const unproven = proof === UNPROVEN;
		if (!unproven && !citationsOnly(proof))
			issues.push(`Row "${name}": Proof is a test or "${UNPROVEN}".`);
		if (control !== "none" && (unproven || !citationsOnly(control)))
			issues.push(
				`Row "${name}": Negative control is "none", or a test beside a proof.`,
			);
	}

	const why = readme.split("## Why afora\n")[1]?.split("\n## ")[0];
	const broken = rowsOf(why ?? "", () => true);
	if (broken.length === 0) issues.push('README.md has no "Why afora" table.');
	for (const [breaks = ""] of broken) {
		if (!claims.some(([name]) => name === breaks))
			issues.push(`README "Why afora" row "${breaks}" has no row in the page.`);
	}
	return issues;
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const read = (path: string) =>
		existsSync(join(root, path))
			? readFileSync(join(root, path), "utf8")
			: undefined;
	const issues = threatModelIssues(
		read("docs/threat-model.md") ?? "",
		read("README.md") ?? "",
		read,
	);
	for (const issue of issues) console.error(issue);
	if (issues.length > 0) process.exit(1);
	console.log("docs/threat-model.md: every test it cites is there.");
}
