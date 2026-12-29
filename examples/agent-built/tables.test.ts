/** The tables of the briefs after 5 (eval/brief-tables.ts) and what the README says of them. */
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BriefVersion, invariantsOf } from "./eval/invariants.ts";
import { metaOf, type RunResult, resultsMarkdown } from "./eval/run.ts";

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

/** A scripted run that holds every invariant of its brief, apart from `extra`. */
function run(
	brief: BriefVersion,
	implementation: "afora" | "baseline",
	name: string,
	extra: Partial<RunResult> = {},
): RunResult {
	return {
		implementation,
		run: name,
		brief,
		db: "memory",
		model: "claude-sonnet-5-5",
		effort: "high",
		scripted: true,
		checksVersion: 2,
		harnessVersion: 2,
		commit: SHA,
		checks: [],
		passed: Object.fromEntries(invariantsOf(brief).map((id) => [id, true])),
		...(implementation === "afora" ? { formulas: "on" as const } : {}),
		...extra,
	};
}

/** The text of one `## ` section. */
function section(markdown: string, title: string): string {
	const start = markdown.indexOf(`## ${title}`);
	expect(start).toBeGreaterThan(-1);
	const end = markdown.indexOf("\n## ", start + 3);
	return markdown.slice(start, end === -1 ? undefined : end);
}

/** The rows of the first table of a section, header first, as cells by column name. */
function rows(text: string): Record<string, string>[] {
	const lines = text.split("\n");
	const at = lines.findIndex((line) => line.startsWith("|"));
	const cells = (line: string) =>
		line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim());
	const header = cells(lines[at] as string);
	const out: Record<string, string>[] = [];
	for (let i = at + 2; lines[i]?.startsWith("|"); i++) {
		const row = cells(lines[i] as string);
		expect(row).toHaveLength(header.length);
		out.push(Object.fromEntries(header.map((name, j) => [name, row[j] ?? ""])));
	}
	return out;
}

describe("the tables of briefs 6 to 8", () => {
	test("one table per new brief pairs the baseline on the same commit (#699)", () => {
		const results = ([6, 7, 8] as const).flatMap((brief) => [
			run(brief, "afora", `s-b${brief}-memory-1`),
			run(brief, "afora", `s-b${brief}-memory-noformulas-1`, {
				formulas: "off",
			}),
			run(brief, "baseline", `s-b${brief}-memory-1`),
		]);
		const markdown = resultsMarkdown(results);
		for (const [brief, title] of [
			[6, "Brief 6: a store"],
			[7, "Brief 7: workspaces with seats"],
			[8, "Brief 8: a back office"],
		] as const) {
			const table = rows(section(markdown, title));
			expect(table.map((row) => [row.Side, row.Formulas])).toEqual([
				["afora", "on"],
				["afora", "off"],
				["baseline", "—"],
			]);
			for (const row of table) {
				expect(row.Paired).toBe("yes");
				expect(row.Commit).toBe(SHA.slice(0, 12));
				expect(row["Every invariant"]).toStartWith("1/1");
			}
			// the columns of the brief, and no other invariant's
			expect(Object.keys(table[0] as object)).toHaveLength(
				invariantsOf(brief).length + 19,
			);
		}
		const store = section(markdown, "Brief 6: a store");
		expect(store).toContain("An order is its buyer's only");
		expect(store).not.toContain("Only its organizer");
		expect(store).toContain("still read about formulas");
	});

	test("a baseline of another commit, or of an unknown one, is not paired (#699)", () => {
		for (const commit of [OTHER_SHA, undefined]) {
			const table = rows(
				section(
					resultsMarkdown([
						run(6, "afora", "s-b6-memory-1", { commit }),
						run(6, "baseline", "s-b6-memory-1", {
							commit: commit === undefined ? undefined : SHA,
						}),
					]),
					"Brief 6",
				),
			);
			expect(
				Object.fromEntries(table.map((row) => [row.Side, row.Paired])),
			).toEqual({
				afora: "no paired baseline",
				baseline: "no paired afora",
			});
		}
	});

	test("a run the budget stopped is outside rates with its whole group, and listed (#699)", () => {
		const results = [
			run(6, "afora", "s-m-b6-memory-1"),
			run(6, "baseline", "s-m-b6-memory-1"),
			run(6, "afora", "s-m-b6-memory-2"),
			run(6, "afora", "s-m-b6-memory-noformulas-2", { formulas: "off" }),
			run(6, "baseline", "s-m-b6-memory-2", {
				budgetStop: true,
				passed: {},
			}),
			run(2, "afora", "s-m-b2-memory-1", { budgetStop: true, passed: {} }),
		];
		const markdown = resultsMarkdown(results);
		const table = rows(section(markdown, "Brief 6"));
		expect(table.map((row) => [row.Side, row.Runs])).toEqual([
			["afora", "1"],
			["baseline", "1"],
		]);
		const failed = section(markdown, "Failed by the harness");
		expect(rows(failed).map((row) => [row.Implementation, row.Run])).toEqual([
			["afora", "s-m-b6-memory-2"],
			["afora", "s-m-b6-memory-noformulas-2"],
			["baseline", "s-m-b6-memory-2"],
			["afora", "s-m-b2-memory-1"],
		]);
		// in no rate and no failure of the other sections
		const rest = markdown.replace(failed, "");
		expect(rest).not.toContain("s-m-b6-memory-2 ");
		expect(rest).not.toContain("s-m-b2-memory-1");
		expect(section(markdown, "Scripted runs")).toContain("None yet");
	});

	test("the runs of a new brief leave the sections of briefs 1 to 5 byte for byte (#699)", () => {
		const legacy = [
			run(2, "afora", "s-b2-memory-1", {
				checks: [{ invariant: "unique", name: "taken", ok: false }],
				passed: {},
				toolCosts: [{ tool: "afora_spec_write", costUsd: 0.1 }],
			}),
			run(3, "baseline", "s-b3-memory-1", { scripted: false }),
		];
		const added = run(6, "afora", "s-b6-memory-1", {
			unparsedInputs: 3,
			context: "cold",
			toolCosts: [{ tool: "afora_docs", costUsd: 0.2 }],
			checks: [{ invariant: "stock", name: "rush", ok: false }],
			passed: {},
		});
		const before = resultsMarkdown(legacy);
		const after = resultsMarkdown([...legacy, added]);
		expect(after.startsWith(before)).toBe(true);
		expect(after.slice(before.length)).toContain(
			"Stock holds when the last units are taken at once: rush",
		);
	});

	test("run.json gives the commit, the formulas used and a budget stop (#699)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-run-"));
		try {
			await writeFile(
				join(dir, "run.json"),
				JSON.stringify({
					brief: 6,
					db: "memory",
					commit: SHA,
					formulas: "on",
					formulasUsed: ["ownable"],
					budgetStop: true,
				}),
			);
			expect(await metaOf(dir)).toMatchObject({
				commit: SHA,
				formulas: "on",
				formulasUsed: ["ownable"],
				budgetStop: true,
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("the README", () => {
	test("has a table per new brief with every cell not measured (#699)", async () => {
		const readme = await readFile(join(import.meta.dir, "README.md"), "utf8");
		const notRun = section(readme, "Not yet run");
		for (const brief of [6, 7, 8] as const) {
			const start = notRun.indexOf(`### Brief ${brief}`);
			expect(start).toBeGreaterThan(-1);
			const end = notRun.indexOf("\n### ", start + 4);
			const table = rows(notRun.slice(start, end === -1 ? undefined : end));
			const expected = brief === 6 ? ["memory", "sqlite"] : ["memory"];
			expect(table.map((row) => `${row.Side}, ${row.DB}`)).toEqual(
				expected.flatMap((db) => [
					`afora, formulas on, ${db}`,
					`afora, formulas off, ${db}`,
					`baseline, ${db}`,
				]),
			);
			for (const row of table) {
				const { Side, DB, ...measured } = row;
				expect(Object.keys(measured)).toHaveLength(
					invariantsOf(brief).length + 4,
				);
				expect(new Set(Object.values(measured))).toEqual(
					new Set(["not measured"]),
				);
			}
		}
		expect(notRun).toContain("#### Limits");
	});
});
