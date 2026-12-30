/**
 * Writes one static page from the status file of the application.
 *
 *   bun scripts/status-page.ts <status.jsonl> [--upgrades <upgrades.jsonl>]
 *     [--incidents <directory>] [--out status.html]
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BUCKETS, type Count, type Line, readStatus } from "../src/status.ts";
import type { UpgradeNote } from "./upgrade-note.ts";

const MINUTE = 60_000;

export interface Incident {
	readonly date: string;
	/** The first line of its report. */
	readonly title: string;
}

const escapeHtml = (value: unknown) =>
	String(value).replace(/[&<>"']/g, (found) => `&#${found.charCodeAt(0)};`);

const table = (
	head: readonly string[],
	rows: readonly (readonly unknown[])[],
) =>
	rows.length === 0
		? "<p>None.</p>"
		: `<table><tr>${head.map((each) => `<th>${each}</th>`).join("")}</tr>${rows
				.map(
					(row) =>
						`<tr>${row.map((each) => `<td>${escapeHtml(each)}</td>`).join("")}</tr>`,
				)
				.join("")}</table>`;

/** The bound of the bucket where the request of rank `q` is. */
function percentileOf(latencies: readonly number[], q: number): string {
	const rank = Math.ceil(latencies.reduce((sum, each) => sum + each, 0) * q);
	let seen = 0;
	for (const [index, count] of latencies.entries()) {
		seen += count;
		if (seen >= rank && count > 0) {
			const bound = BUCKETS[index];
			return bound === undefined ? `> ${BUCKETS.at(-1)} ms` : `≤ ${bound} ms`;
		}
	}
	return "-";
}

const share = (part: number, whole: number) =>
	whole === 0 ? "-" : `${((100 * part) / whole).toFixed(2)} %`;

export function pageOf({
	lines,
	upgrades = [],
	incidents = [],
	now,
}: {
	lines: readonly Line[];
	upgrades?: readonly UpgradeNote[];
	incidents?: readonly Incident[];
	now: number;
}): string {
	const operations = new Map<string, Count>();
	const up = new Set<number>();
	for (const line of lines) {
		up.add(line.t);
		for (const [
			name,
			[requests, errors, unexpected, latencies],
		] of Object.entries(line.o)) {
			const total = operations.get(name) ?? [0, 0, 0, []];
			total[0] += requests;
			total[1] += errors;
			total[2] += unexpected;
			for (const [index, count] of latencies.entries()) {
				total[3][index] = (total[3][index] ?? 0) + count;
			}
			operations.set(name, total);
		}
	}
	// The minute that runs has no line yet, so it is not counted as down.
	const first = Math.min(...up);
	const last = Math.max(...up, Math.floor(now / MINUTE) * MINUTE - MINUTE);
	const seen = up.size === 0 ? 0 : (last - first) / MINUTE + 1;
	const latest = lines.at(-1);

	return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Memberships: status</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:.25rem .5rem;text-align:left}</style>
<h1>Memberships: status</h1>
<p><strong>This reference application is not deployed yet.</strong> The numbers below come from a run on a local machine.</p>
<p>Written ${new Date(now).toISOString()}. Running version: ${escapeHtml(latest?.v || "-")}.</p>
<h2>Uptime</h2>
<p data-up="${up.size}" data-seen="${seen}">${(up.size / 1440).toFixed(2)} days up, ${share(up.size, seen)} of the minutes since ${up.size === 0 ? "-" : new Date(first).toISOString()}.</p>
<p>As seen by the process: a network outage in front of it is not counted.</p>
<h2>Operations</h2>
${table(
	["Operation", "Requests", "p50", "p95", "p99", "Errors", "Unexpected"],
	[...operations]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, [requests, errors, unexpected, latencies]]) => [
			name,
			requests,
			percentileOf(latencies, 0.5),
			percentileOf(latencies, 0.95),
			percentileOf(latencies, 0.99),
			share(errors, requests),
			unexpected,
		]),
)}
<p>Errors are the requests that were refused or failed; unexpected are those no declared exception covers.</p>
<h2>Upgrades</h2>
${table(
	[
		"Date",
		"From",
		"To",
		"Outcome",
		"Seconds",
		"Spec changes",
		"Schema changes",
		"afora check",
	],
	upgrades.map((note) => [
		note.at,
		note.from ?? "-",
		note.to,
		note.outcome,
		note.seconds,
		note.spec.join(", ") || "none",
		note.schema.join(", ") || "none",
		Object.entries(note.check)
			.map(([code, count]) => `${code} × ${count}`)
			.join(", ") || "no issues",
	]),
)}
<h2>Incidents</h2>
${table(
	["Date", "What"],
	incidents.map(({ date, title }) => [date, title]),
)}
</html>
`;
}

/** The reports of `directory`, `<date>.md` each, the newest first. */
export async function incidentsOf(directory: string): Promise<Incident[]> {
	if (!existsSync(directory)) return [];
	const found = (await readdir(directory))
		.filter((name) => /^\d{4}-\d{2}-\d{2}.*\.md$/.test(name))
		.sort()
		.reverse();
	return Promise.all(
		found.map(async (name) => ({
			date: name.slice(0, 10),
			title:
				(await readFile(join(directory, name), "utf8"))
					.split("\n")[0]
					?.replace(/^#+\s*/, "") ?? "",
		})),
	);
}

export async function upgradesOf(file: string): Promise<UpgradeNote[]> {
	if (!existsSync(file)) return [];
	return (await readFile(file, "utf8"))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as UpgradeNote);
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			upgrades: { type: "string" },
			incidents: {
				type: "string",
				default: join(import.meta.dir, "../incidents"),
			},
			out: { type: "string", default: "status.html" },
		},
	});
	const [file] = positionals;
	if (file === undefined) {
		throw new Error("Which status file? bun scripts/status-page.ts <file>");
	}
	await writeFile(
		values.out,
		pageOf({
			lines: await readStatus(file),
			upgrades: values.upgrades ? await upgradesOf(values.upgrades) : [],
			incidents: await incidentsOf(values.incidents),
			now: Date.now(),
		}),
	);
}
