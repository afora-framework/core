/**
 * Writes what `packages/maturity.json` says where a reader looks for it: the
 * badge of each README, the `Level` column of the packages in README.md, and
 * the data `@afora/codegen` reads, which cannot reach a file outside its
 * package.
 *
 *   bun scripts/gen-maturity.ts           write them
 *   bun scripts/gen-maturity.ts --check   write nothing; exit 1 when one is stale
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Entry,
	type Level,
	type Maturity,
	readMaturity,
	specifierOf,
} from "./maturity";

const START = "<!-- maturity:start -->";
const END = "<!-- maturity:end -->";
const POLICY =
	"https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity";
/** The colors of docs/brand.md. */
const COLORS: Record<Level, string> = {
	experimental: "E4572E",
	stable: "4E7C5B",
	proven: "21504F",
};
const DATA = "packages/codegen/src/maturity-data.ts";

const labelOf = ({ level, marked }: Entry): string =>
	marked ? `${level} (marked ${marked.date})` : level;

/** The badge of an entry: its image and what it says. */
function badgeOf({ level, marked }: Entry) {
	// shields.io reads `--` as one dash
	const message = marked
		? `${level}%20·%20marked%20${marked.date.replaceAll("-", "--")}`
		: level;
	return {
		alt: marked ? `afora: ${level}, marked ${marked.date}` : `afora: ${level}`,
		src: `https://img.shields.io/badge/afora-${message}-${COLORS[level]}`,
	};
}

/** The entries that differ from the package, as `./std`, `./plans` experimental. */
function othersOf(
	entries: Record<string, Entry>,
	code: (name: string) => string,
): string {
	const own = labelOf(entries["."] as Entry);
	const groups = new Map<string, string[]>();
	for (const [name, entry] of Object.entries(entries)) {
		const label = labelOf(entry);
		if (label === own) continue;
		groups.set(label, [...(groups.get(label) ?? []), code(name)]);
	}
	if (groups.size === 0) return "";
	const told = [...groups].map(
		([label, names]) => `${names.join(", ")} ${label}`,
	);
	return `Entries: ${told.join("; ")}.`;
}

/** The block of a package README, in markdown. */
function markdownOf(entries: Record<string, Entry>): string {
	const { alt, src } = badgeOf(entries["."] as Entry);
	const others = othersOf(entries, (name) => `\`${name}\``);
	return `\n\n[![${alt}](${src})](${POLICY})\n${others && `\n${others}\n`}\n`;
}

/** The block of README.md, inside its paragraph of HTML badges. */
function htmlOf(entries: Record<string, Entry>): string {
	const { alt, src } = badgeOf(entries["."] as Entry);
	const others = othersOf(entries, (name) => `<code>${name}</code>`);
	return `\n  <a href="${POLICY}"><img alt="${alt}" src="${src}"></a>\n${others && `  <br>${others}\n`}  `;
}

function between(text: string, file: string, block: string): string {
	const [from, to] = [text.indexOf(START), text.indexOf(END)];
	if (from < 0 || to < from) {
		throw new Error(`${file} needs the lines ${START} and ${END}.`);
	}
	return text.slice(0, from + START.length) + block + text.slice(to);
}

/** Rewrites the `Level` column of the table under `## Packages`. */
function tableOf(text: string, data: Maturity): string {
	const lines = text.split("\n");
	const head = lines.indexOf("## Packages") + 2;
	const cellsOf = (line: string) => line.split("|");
	const at = cellsOf(lines[head] ?? "").findIndex(
		(cell) => cell.trim() === "Level",
	);
	if (head < 2 || at < 0) {
		throw new Error("README.md needs a table of `## Packages` with `Level`.");
	}
	const missing = new Set(Object.keys(data.packages));
	for (let row = head + 2; lines[row]?.startsWith("|"); row++) {
		const cells = cellsOf(lines[row] as string);
		const name = /`([^`]+)`/.exec(cells[1] ?? "")?.[1] ?? "";
		const entry = data.packages[name]?.entries["."];
		if (!entry) throw new Error(`README.md: ${name} has no level.`);
		missing.delete(name);
		cells[at] = ` ${labelOf(entry).padEnd("experimental".length)} `;
		lines[row] = cells.join("|");
	}
	if (missing.size > 0) {
		throw new Error(`README.md has no row for ${[...missing].join(", ")}.`);
	}
	return lines.join("\n");
}

const keyOf = (name: string): string =>
	/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);

/** An object literal of one value per line, as the formatter leaves it. */
function literalOf(value: unknown, depth: number): string {
	if (typeof value !== "object" || value === null) return JSON.stringify(value);
	const tabs = "\t".repeat(depth);
	const fields = Object.entries(value).map(
		([name, one]) => `${tabs}\t${keyOf(name)}: ${literalOf(one, depth + 1)},`,
	);
	return `{\n${fields.join("\n")}\n${tabs}}`;
}

function dataOf({ packages, parts }: Maturity): string {
	const entries = Object.entries(packages).flatMap(([name, stated]) =>
		Object.entries(stated.entries).map(([entry, { level, catalog, next }]) => [
			specifierOf(name, entry),
			{ level, ...(catalog && { catalog }), next },
		]),
	);
	const listed = Object.entries(parts).map(([id, { level, next }]) => [
		id,
		{ level, next },
	]);
	return `// Written by \`bun run docs:maturity\` from packages/maturity.json.
type Level = "experimental" | "stable" | "proven";

export const MATURITY_ENTRIES: Readonly<
	Record<
		string,
		{
			readonly level: Level;
			readonly catalog?: Readonly<Record<string, Level>>;
			readonly next: number | null;
		}
	>
> = ${literalOf(Object.fromEntries(entries), 0)};

export const MATURITY_PARTS: Readonly<
	Record<string, { readonly level: Level; readonly next: number | null }>
> = ${literalOf(Object.fromEntries(listed), 0)};
`;
}

/** What each file that shows a level should hold, by its path. */
export function viewsOf(root: string, data: Maturity): Map<string, string> {
	const read = (file: string) => readFileSync(join(root, file), "utf8");
	const views = new Map<string, string>();
	for (const [name, { entries }] of Object.entries(data.packages) as [
		string,
		{ entries: Record<string, Entry> },
	][]) {
		if (name === "@afora/core") {
			const readme = between(read("README.md"), "README.md", htmlOf(entries));
			views.set("README.md", tableOf(readme, data));
			continue;
		}
		const file = `packages/${name.replace("@afora/", "")}/README.md`;
		views.set(file, between(read(file), file, markdownOf(entries)));
	}
	views.set(DATA, dataOf(data));
	return views;
}

/** The files that no longer say what `data` does. */
export function staleViews(root: string, data: Maturity): string[] {
	return [...viewsOf(root, data)]
		.filter(([file, content]) => {
			const path = join(root, file);
			return !existsSync(path) || readFileSync(path, "utf8") !== content;
		})
		.map(([file]) => file);
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const data = readMaturity(root);
	const stale = staleViews(root, data);
	if (process.argv.includes("--check")) {
		for (const file of stale) {
			console.error(`${file} is stale: run \`bun run docs:maturity\`.`);
		}
		if (stale.length > 0) process.exit(1);
		console.log("The levels shown are those of packages/maturity.json.");
	} else {
		const views = viewsOf(root, data);
		for (const file of stale) {
			writeFileSync(join(root, file), views.get(file) as string);
		}
		console.log(`Wrote ${stale.length} files.`);
	}
}
