/**
 * Writes the table of supported versions (VERSIONING.md, "Supported
 * versions") in VERSIONING.md and README.md, and the same rows for
 * `afora check` in packages/codegen/src/versions-data.ts.
 *
 * It reads only the dated headings of stable versions in CHANGELOG.md
 * (`## 27.0.0 — 2026-12-01`): a prerelease adds no line and ends none. It uses
 * no network and no clock, so the output changes only when the CHANGELOG does.
 *
 * Run: `bun run docs:versions`, or with `--check` to fail when a file is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionLine } from "../packages/codegen/src/versions-data";

const HEADING = /^## (\d+)\.(\d+)\.(\d+) — (\d{4}-\d{2}-\d{2})\s*$/;
const START = "<!-- versions:start -->";
const END = "<!-- versions:end -->";
const TABLES = ["VERSIONING.md", "README.md"];
const DATA = "packages/codegen/src/versions-data.ts";
/** How long the last minor of a major keeps getting fixes after the next. */
const MONTHS_AFTER_MAJOR = 3;

type Release = { major: number; minor: number; patch: number; date: string };

/** The stable releases dated in a changelog, outside its code fences. */
export function releasesOf(changelog: string): Release[] {
	const releases: Release[] = [];
	let fenced = false;
	for (const line of changelog.split("\n")) {
		if (line.trimStart().startsWith("```")) fenced = !fenced;
		const [, major, minor, patch, date] =
			(fenced ? null : HEADING.exec(line)) ?? [];
		if (!date) continue;
		releases.push({
			major: Number(major),
			minor: Number(minor),
			patch: Number(patch),
			date,
		});
	}
	return releases;
}

/** `date` plus `months` calendar months, staying within the month it lands in. */
function monthsAfter(date: string, months: number): string {
	const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
	const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
	return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last)))
		.toISOString()
		.slice(0, 10);
}

/** One row for each minor line, the newest first. */
export function linesOfReleases(releases: readonly Release[]): VersionLine[] {
	const ordered = [...releases].sort(
		(a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch,
	);
	const lines = new Map<string, { first: Release; latest: Release }>();
	for (const release of ordered) {
		const key = `${release.major}.${release.minor}`;
		const first = lines.get(key)?.first ?? release;
		lines.set(key, { first, latest: release });
	}
	const all = [...lines];
	return all
		.map(([line, { first, latest }], at) => {
			const next = all[at + 1]?.[1].first;
			let ends: string | null = null;
			if (next?.major === first.major) ends = next.date;
			// 0.0.x, before the versions of VERSIONING.md, ended at 27.0.0
			else if (next && first.major === 0) ends = next.date;
			else if (next) ends = monthsAfter(next.date, MONTHS_AFTER_MAJOR);
			const version = `${latest.major}.${latest.minor}.${latest.patch}`;
			return { line, latest: version, ends };
		})
		.reverse();
}

function tableOf(lines: readonly VersionLine[]): string {
	return [
		"| Line | Latest version | Fixes until |",
		"| ---- | -------------- | ----------- |",
		...lines.map(
			({ line, latest, ends }) => `| ${line} | ${latest} | ${ends ?? "—"} |`,
		),
		"",
		"Written from the CHANGELOG when a release is prepared; npm has the versions published since. `—`: no end date is set.",
	].join("\n");
}

function dataOf(lines: readonly VersionLine[]): string {
	const rows = lines.map(({ line, latest, ends }) => {
		const until = ends === null ? "null" : `"${ends}"`;
		return `\t{ line: "${line}", latest: "${latest}", ends: ${until} },`;
	});
	return `/** Written by scripts/gen-versions.ts from CHANGELOG.md: do not edit. */

export type VersionLine = {
	line: string;
	latest: string;
	/** The day its fixes stop (\`YYYY-MM-DD\`), \`null\` while none is set. */
	ends: string | null;
};

export const VERSION_LINES: readonly VersionLine[] = [
${rows.join("\n")}
];
`;
}

/** What each file of `root` should hold. */
function outputsOf(root: string): [path: string, text: string][] {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	const lines = linesOfReleases(releasesOf(read("CHANGELOG.md")));
	const table = tableOf(lines);
	const tables = TABLES.map((path): [string, string] => {
		const text = read(path);
		const start = text.indexOf(START);
		const end = text.indexOf(END);
		if (start < 0 || end < start) {
			throw new Error(`${path} has no ${START} and ${END} markers`);
		}
		const head = text.slice(0, start + START.length);
		return [path, `${head}\n\n${table}\n\n${text.slice(end)}`];
	});
	return [...tables, [DATA, dataOf(lines)]];
}

/** Writes the files that are stale, and names them. */
export function writeVersions(root: string, check = false): string[] {
	const stale = outputsOf(root).filter(([path, text]) => {
		try {
			return readFileSync(join(root, path), "utf8") !== text;
		} catch {
			return true;
		}
	});
	if (!check) {
		for (const [path, text] of stale) writeFileSync(join(root, path), text);
	}
	return stale.map(([path]) => path);
}

if (import.meta.main) {
	const check = process.argv.includes("--check");
	const stale = writeVersions(join(import.meta.dirname, ".."), check);
	if (check && stale.length) {
		console.error(
			`Stale: ${stale.join(", ")}. Run \`bun run docs:versions\` and commit.`,
		);
		process.exit(1);
	}
	console.log("The supported versions are those of CHANGELOG.md.");
}
