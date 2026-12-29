/**
 * The report of .github/workflows/ecosystem-scheduled.yml: reads the results of
 * the run and, when a listed package regressed, opens or updates one issue with
 * the commits since its last pass.
 *
 *   NAMES='["a"]' bun scripts/ecosystem-report.ts   # with GH_TOKEN and GITHUB_*
 *
 * The results come from runners that ran the code of others, so a file is taken
 * only when it is exactly what the runner writes, about a listed name. Nothing
 * a package printed is read. Built-ins and `gh` only: the job installs nothing.
 */
import {
	appendFileSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Result } from "./ecosystem.ts";
import { isPackageName, parseEcosystem } from "./ecosystem-list.ts";
import { parseVersion } from "./release-channel.ts";

/** Runs `gh` with these arguments and returns what it prints; throws if it fails. */
export type Gh = (args: string[]) => string;

export const TITLE = "Ecosystem: a listed package fails against the next core";
const AUTHOR = "github-actions[bot]";
const WORKFLOW = "ecosystem-scheduled.yml";
const MAX_BYTES = 4096;
/** How far back a last pass is looked for: the artifacts live 30 days. */
const RUNS = 10;

const isVersion = (value: string) => parseVersion(value) !== undefined;

const FIELDS: Record<keyof Result, (value: string) => boolean> = {
	name: isPackageName,
	outcome: (value) =>
		["pass", "regression", "control-failed", "untestable"].includes(value),
	control: isVersion,
	core: isVersion,
	sha: (value) => /^[0-9a-f]{40}$/.test(value),
};

function resultOf(path: string, names: ReadonlySet<string>) {
	if (statSync(path).size > MAX_BYTES) return undefined;
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(FIELDS) as (keyof Result)[];
	const exact =
		Object.keys(record).length === keys.length &&
		keys.every((key) => {
			const field = record[key];
			return typeof field === "string" && FIELDS[key](field);
		});
	return exact && names.has(record.name as string)
		? (record as unknown as Result)
		: undefined;
}

/** The results under `dir`, and how many files were not one. */
export function readResults(dir: string, names: readonly string[]) {
	const listed = new Set(names);
	const found = new Map<string, Result>();
	let dropped = 0;
	const walk = (folder: string) => {
		const entries = readdirSync(folder, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else {
				// a link is not followed
				const result = entry.isFile() ? resultOf(path, listed) : undefined;
				if (result && !found.has(result.name)) found.set(result.name, result);
				else dropped++;
			}
		}
	};
	walk(dir);
	return { results: [...found.values()], dropped };
}

/** The names the workflow that ran the packages gave. */
export function namesOf(json: string): string[] {
	const names: unknown = JSON.parse(json);
	if (!Array.isArray(names) || !names.every(isPackageName))
		throw new Error("names: expected a list of package names");
	return names;
}

export interface ReportInput {
	readonly gh: Gh;
	/** The listed packages. */
	readonly names: readonly string[];
	/** `owner/repository`. */
	readonly repository: string;
	readonly server: string;
	readonly runId: number;
}

/** The results of one run; throws when it has none to download. */
function download(input: ReportInput, run: number) {
	const dir = mkdtempSync(join(tmpdir(), "afora-report-"));
	try {
		input.gh([
			"run",
			"download",
			String(run),
			"--repo",
			input.repository,
			"--pattern",
			"ecosystem-result-*",
			"--dir",
			dir,
		]);
		return readResults(dir, input.names);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * The earlier runs of this workflow on main that only this repository can make.
 * A pull request of a fork whose branch is called main is listed there too,
 * with whatever results it cares to upload.
 */
function earlierRuns(input: ReportInput): number[] {
	// asked for by event, so that the runs of others do not fill the page
	return ["schedule", "workflow_dispatch"]
		.flatMap((event) => {
			const { workflow_runs } = JSON.parse(
				input.gh([
					"api",
					`repos/${input.repository}/actions/workflows/${WORKFLOW}/runs?branch=main&event=${event}&per_page=100`,
				]),
			) as {
				workflow_runs: {
					id: number;
					head_repository?: { full_name?: string };
				}[];
			};
			return workflow_runs;
		})
		.filter(
			({ id, head_repository }) =>
				id !== input.runId && head_repository?.full_name === input.repository,
		)
		.map(({ id }) => id)
		.sort((a, b) => b - a)
		.slice(0, RUNS);
}

/** The commit of the last pass of each name, in those runs. */
function lastPasses(input: ReportInput, names: readonly string[]) {
	const passes = new Map<string, string>();
	for (const run of earlierRuns(input)) {
		if (passes.size === names.length) break;
		let results: Result[];
		try {
			({ results } = download(input, run));
		} catch {
			// expired, or a run that wrote none
			continue;
		}
		for (const { name, outcome, sha } of results)
			if (outcome === "pass" && names.includes(name) && !passes.has(name))
				passes.set(name, sha);
	}
	return passes;
}

/** This run's results; none at all when every job ended before writing one. */
function current(input: ReportInput) {
	try {
		return download(input, input.runId);
	} catch (error) {
		// what `gh` says of a run with no artifact, or none of this name
		if (!/no valid artifacts|no artifact matches/.test(String(error)))
			throw error;
		return { results: [] as Result[], dropped: 0 };
	}
}

/** The commit and the run that published it to `next`, when there is one. */
function released(input: ReportInput, sha: string) {
	const [run] = JSON.parse(
		input.gh([
			"run",
			"list",
			"--repo",
			input.repository,
			"--workflow",
			"release.yml",
			"--commit",
			sha,
			"--limit",
			"1",
			"--json",
			"number",
		]),
	) as { number?: unknown }[];
	return Number.isInteger(run?.number)
		? `${sha} (release run #${run?.number})`
		: sha;
}

function openIssue(input: ReportInput): number | undefined {
	const issues = JSON.parse(
		input.gh([
			"api",
			`repos/${input.repository}/issues?state=open&creator=${encodeURIComponent(AUTHOR)}&per_page=100`,
		]),
	) as {
		number: number;
		title: string;
		user?: { login?: string };
		pull_request?: unknown;
	}[];
	// anyone can copy a title, so the author counts
	return issues.find(
		(issue) =>
			issue.title === TITLE &&
			issue.user?.login === AUTHOR &&
			issue.pull_request === undefined,
	)?.number;
}

/**
 * The text of the report, after opening or updating the issue when there is a
 * regression. Every value in it was checked against a grammar, and a name is
 * always in code, so nothing in it mentions anyone.
 */
export function report(input: ReportInput): string {
	if (input.names.length === 0) return "No package is listed.";
	const { results, dropped } = current(input);
	const regressions = results.filter(({ outcome }) => outcome === "regression");
	const answered = new Set(results.map(({ name }) => name));
	const silent = input.names.filter((name) => !answered.has(name));
	const run = `${input.server}/${input.repository}/actions/runs/${input.runId}`;

	const untestable = results
		.filter(({ outcome }) => outcome === "untestable")
		.map(({ name }) => name);
	const quoted = (names: readonly string[]) =>
		names.map((name) => `\`${name}\``).join(", ");

	const notes: string[] = [];
	if (untestable.length > 0)
		notes.push(
			`Cannot be tested here, for an \`@afora\` package that is not built from this ref: ${quoted(untestable)}.`,
		);
	if (silent.length > 0)
		notes.push(`No result (cancelled or timed out): ${quoted(silent)}.`);
	if (dropped > 0)
		notes.push(
			`${dropped} result file(s) not as the runner writes them were left out.`,
		);
	notes.push(`Run: ${run}`);
	if (regressions.length === 0)
		return ["No regression.", ...notes].join("\n\n");

	const passes = lastPasses(
		input,
		regressions.map(({ name }) => name),
	);
	const sections = regressions.map(({ name, sha }) => {
		const good = passes.get(name);
		return [
			`### \`${name}\``,
			"",
			`Failing: ${released(input, sha)}`,
			...(good === undefined
				? ["No passing run on record."]
				: [
						`Last passing: ${released(input, good)}`,
						`Commits between them: ${input.server}/${input.repository}/compare/${good}...${sha}`,
					]),
		].join("\n");
	});
	const body = [
		"These listed packages pass their tests with their control version of `@afora/core` and fail with the one built from `dev`.",
		[
			"| Package | Core | Control |",
			"|---|---|---|",
			...regressions.map(
				({ name, core, sha, control }) =>
					`| \`${name}\` | ${core} (${sha.slice(0, 7)}) | ${control} |`,
			),
		].join("\n"),
		...sections,
		...notes,
	].join("\n\n");

	const dir = mkdtempSync(join(tmpdir(), "afora-report-"));
	try {
		const file = join(dir, "issue.md");
		writeFileSync(file, `${body}\n`);
		const number = openIssue(input);
		input.gh([
			"issue",
			...(number === undefined
				? ["create", "--title", TITLE]
				: ["edit", String(number)]),
			"--repo",
			input.repository,
			"--body-file",
			file,
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return body;
}

const gh: Gh = (args) => {
	const done = Bun.spawnSync(["gh", ...args], { stderr: "pipe" });
	const problem = done.stderr.toString();
	process.stderr.write(problem);
	if (done.exitCode !== 0)
		throw new Error(`gh ${args[0]} ${args[1]} failed: ${problem.trim()}`);
	return done.stdout.toString();
};

if (import.meta.main) {
	const env = (name: string) => {
		const value = process.env[name];
		if (!value) throw new Error(`${name} is missing`);
		return value;
	};
	const repository = env("GITHUB_REPOSITORY");
	// GitHub does not say whether a called workflow that failed still gives its
	// outputs, and a failure is when this runs: then the list of dev is read
	const names = process.env.NAMES
		? namesOf(process.env.NAMES)
		: parseEcosystem(
				gh([
					"api",
					"-H",
					"Accept: application/vnd.github.raw+json",
					`repos/${repository}/contents/ecosystem.json?ref=dev`,
				]),
			).map(({ name }) => name);
	const text = report({
		gh,
		names,
		repository,
		server: env("GITHUB_SERVER_URL"),
		runId: Number(env("GITHUB_RUN_ID")),
	});
	console.log(text);
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary) appendFileSync(summary, `${text}\n`);
}
