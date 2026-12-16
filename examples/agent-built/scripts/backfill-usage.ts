/**
 * Writes the usage and cost of runs made before run.json recorded them, from
 * their transcripts as published in a release asset: `usage`, `costUsd` and
 * `aforaVersion` in each run.json, and each run's usage.json (scripts/usage.ts).
 *
 *   bun scripts/backfill-usage.ts --date 2026-12-15 --into /some/scratch/dir [--asset file.tar.gz]
 *
 * It downloads the asset of the evaluation of that date with `gh release
 * download` into --into (never into the repository: the transcripts stay out
 * of git), or reads --asset, and refuses to go on unless the SHA-256 of the
 * asset is the published one, the SHA-256 of each transcript is the one its
 * run names, and every run of that evaluation has its transcript. Calls no
 * model; running it again gives the same files.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	addUsage,
	NO_USAGE,
	parseTranscript,
	roundUsd,
	type Usage,
	usageReport,
	writeUsageJson,
} from "./usage.ts";

const ROOT = resolve(import.meta.dir, "..");
const REPOSITORY = "afora-framework/core";

/** A published evaluation: its asset, and what its runs were made with. */
export interface Evaluation {
	readonly asset: string;
	readonly sha256: string;
	/** The directories of its runs under runs/ and baseline/runs/ start with these. */
	readonly prefixes: readonly string[];
	readonly runs: number;
	/** The version of the code the runs were made on (the release whose code it is). */
	readonly aforaVersion: string;
	/**
	 * The SHA-256 of the transcripts their run.json does not name: the two
	 * failed runs of 2026-12-15 wrote run.json before their transcript (README.md).
	 */
	readonly transcripts?: Readonly<Record<string, string>>;
}

export const EVALUATIONS: Readonly<Record<string, Evaluation>> = {
	// dev commit fd8fe85: its src/ and packages/ are those of v27.1.0-beta.4,
	// released from it; its package.json still said 27.1.0-beta.3
	"2026-12-14": {
		asset: "agent-built-transcripts-2026-12-14.tar.gz",
		sha256: "dfa14e27abc6ce550c8df8362b670d9d71ea2fc73d12f63131cbe56dcebbd285",
		prefixes: ["2026-12-14T18-25-"],
		runs: 60,
		aforaVersion: "27.1.0-beta.4",
	},
	// commit 6e1e980: the code of v27.1.0-beta.5
	"2026-12-15": {
		asset: "agent-built-transcripts-2026-12-15.tar.gz",
		sha256: "307d785bc3e95752da9358918b51c04bdf5981feb9c4756afc0490a5c613161c",
		prefixes: ["2026-12-15T03-"],
		runs: 30,
		aforaVersion: "27.1.0-beta.5",
		transcripts: {
			"runs/2026-12-15T03-31-23-claude-sonnet-5-5-b2-memory-4":
				"86261243d5e32013f6115c160b69fb656435db35ec9b45530de280857501199c",
			"runs/2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-5":
				"f5cdc6414432509aaf41edde22027b92c13781bbb77e4ee1a111a6e7a1fc3357",
		},
	},
	// the paired baseline on the same commit 6e1e980, run 49538538236: the
	// baseline does not use afora, the version is that of the evaluation it pairs with
	"2026-12-15-baseline": {
		asset: "agent-built-transcripts-2026-12-15-baseline.tar.gz",
		sha256: "e0f3481406d59c5e8640cea8ba69b5e34ee21541235eac734d1c58048f26d16f",
		prefixes: ["2026-12-15T12-21-"],
		runs: 30,
		aforaVersion: "27.1.0-beta.5",
	},
};

const sha256 = (bytes: Uint8Array | string): string =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function run(command: string[]): Promise<string> {
	const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	if (code !== 0) {
		throw new Error(`${command[0]} failed (exit ${code}): ${stderr.trim()}`);
	}
	return stdout;
}

/** Every transcript.jsonl under `dir`, by the run it belongs to: `runs/<name>` or `baseline/runs/<name>`. */
async function transcriptsUnder(dir: string): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	const entries = await readdir(dir, { recursive: true });
	for (const entry of entries) {
		const path = String(entry);
		if (!path.endsWith("/transcript.jsonl")) continue;
		const parts = path.split("/");
		const name = parts.at(-2) as string;
		const side =
			parts.at(-3) === "runs" && parts.at(-4) === "baseline"
				? "baseline/runs"
				: parts.at(-3) === "runs"
					? "runs"
					: undefined;
		if (!side) continue;
		found.set(`${side}/${name}`, join(dir, path));
	}
	return found;
}

/** The runs of an evaluation in the repository, as `runs/<name>` and `baseline/runs/<name>`. */
async function runsOf(evaluation: Evaluation, root: string): Promise<string[]> {
	const runs: string[] = [];
	for (const side of ["runs", "baseline/runs"]) {
		const parent = join(root, side);
		if (!existsSync(parent)) continue;
		for (const name of (await readdir(parent)).sort()) {
			if (evaluation.prefixes.some((prefix) => name.startsWith(prefix))) {
				runs.push(`${side}/${name}`);
			}
		}
	}
	return runs;
}

export interface BackfillResult {
	readonly runs: number;
	readonly usage: Usage;
	readonly costUsd: number;
	/** The cost by side: `runs` (afora) and `baseline/runs`. */
	readonly bySide: Readonly<Record<string, number>>;
}

/**
 * Backfills the runs of an evaluation from the transcripts extracted into
 * `transcripts`; checks every hash first and writes nothing when one differs.
 */
export async function backfill(
	evaluation: Evaluation,
	transcripts: string,
	root = ROOT,
): Promise<BackfillResult> {
	const found = await transcriptsUnder(transcripts);
	const runs = await runsOf(evaluation, root);
	if (runs.length !== evaluation.runs) {
		throw new Error(
			`Expected ${evaluation.runs} runs, found ${runs.length} in the repository.`,
		);
	}
	const work: {
		run: string;
		json: Record<string, unknown>;
		text: string;
	}[] = [];
	for (const runName of runs) {
		const file = found.get(runName);
		if (!file) throw new Error(`${runName} has no transcript in the asset.`);
		const json = JSON.parse(
			await readFile(join(root, runName, "run.json"), "utf8"),
		) as Record<string, unknown>;
		const expected =
			typeof json.transcriptSha256 === "string"
				? json.transcriptSha256
				: evaluation.transcripts?.[runName];
		const text = await readFile(file, "utf8");
		if (!expected) {
			throw new Error(`${runName}: no SHA-256 to check its transcript with.`);
		}
		if (sha256(text) !== expected) {
			throw new Error(
				`${runName}: the transcript's SHA-256 is not the one its run names.`,
			);
		}
		work.push({ run: runName, json, text });
	}

	let usage = NO_USAGE;
	let cost = 0;
	const bySide: Record<string, number> = {};
	for (const { run: runName, json, text } of work) {
		const model = typeof json.model === "string" ? json.model : "unknown";
		const report = usageReport(parseTranscript(text), {
			model,
			failed: typeof json.error === "string",
		});
		const dir = join(root, runName);
		await writeUsageJson(dir, report);
		const updated = {
			...json,
			aforaVersion: json.aforaVersion ?? evaluation.aforaVersion,
			usage: report.usage,
			...(report.costUsd !== undefined ? { costUsd: report.costUsd } : {}),
		};
		await writeFile(join(dir, "run.json"), `${JSON.stringify(updated)}\n`);
		usage = addUsage(usage, report.usage);
		cost += report.costUsd ?? 0;
		const side = runName.startsWith("baseline/") ? "baseline/runs" : "runs";
		bySide[side] = (bySide[side] ?? 0) + (report.costUsd ?? 0);
	}
	return {
		runs: work.length,
		usage,
		costUsd: roundUsd(cost),
		bySide: Object.fromEntries(
			Object.entries(bySide).map(([side, usd]) => [side, roundUsd(usd)]),
		),
	};
}

/**
 * Downloads the asset (unless one is given), checks its SHA-256 and extracts
 * it into a fresh directory under `into`; gives that directory.
 */
/**
 * The first member of an archive that is not safe to extract, from its
 * listing (`tar -tzf`) and its long listing (`tar -tvzf`, GNU or bsdtar): an
 * absolute name, a name with `..`, or a member that is neither a regular file
 * nor a directory (a symbolic or hard link, a device...).
 */
export function unsafeMember(names: string, long: string): string | undefined {
	const members = names.split("\n").filter(Boolean);
	const kinds = long.split("\n").filter(Boolean);
	if (members.length !== kinds.length) return "(the listings disagree)";
	return members.find(
		(member, i) =>
			member.startsWith("/") ||
			member.split("/").includes("..") ||
			!["-", "d"].includes(kinds[i]?.[0] ?? ""),
	);
}

export async function fetchTranscripts(
	date: string,
	evaluation: Evaluation,
	into: string,
	asset?: string,
): Promise<string> {
	const inside = relative(ROOT, resolve(into));
	if (!inside.startsWith("..") && !inside.startsWith("/")) {
		throw new Error(
			"--into must be outside the example: the transcripts stay out of git.",
		);
	}
	await mkdir(into, { recursive: true });
	let file = asset;
	if (!file) {
		await run([
			"gh",
			"release",
			"download",
			`eval-agent-built-${date}`,
			"--repo",
			REPOSITORY,
			"--pattern",
			evaluation.asset,
			"--dir",
			into,
			"--clobber",
		]);
		file = join(into, evaluation.asset);
	}
	const digest = sha256(new Uint8Array(await Bun.file(file).arrayBuffer()));
	if (digest !== evaluation.sha256) {
		throw new Error(
			`${file}: SHA-256 ${digest}, not the published ${evaluation.sha256}.`,
		);
	}
	// the archive is data: refuse a member that would land outside its directory,
	// and any member that is not a file or a directory (a link could point out)
	const unsafe = unsafeMember(
		await run(["tar", "-tzf", file]),
		await run(["tar", "-tvzf", file]),
	);
	if (unsafe) throw new Error(`${file}: unsafe member ${unsafe}.`);
	const target = join(into, `extracted-${date}`);
	await rm(target, { recursive: true, force: true });
	await mkdir(target, { recursive: true });
	await run(["tar", "-xzf", file, "-C", target]);
	return target;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			date: { type: "string" },
			into: { type: "string" },
			asset: { type: "string" },
		},
	});
	const date = values.date ?? "";
	const evaluation = EVALUATIONS[date];
	if (!evaluation) {
		throw new Error(
			`--date must be one of ${Object.keys(EVALUATIONS).join(", ")}.`,
		);
	}
	if (!values.into) throw new Error("--into <directory> is required.");
	const transcripts = await fetchTranscripts(
		date,
		evaluation,
		values.into,
		values.asset,
	);
	const result = await backfill(evaluation, transcripts);
	console.log(
		`${result.runs} runs of ${date}: ${result.usage.requests} requests, estimated cost $${result.costUsd.toFixed(4)} (${Object.entries(
			result.bySide,
		)
			.map(([side, usd]) => `${side} $${usd.toFixed(4)}`)
			.join(", ")}).`,
	);
}
