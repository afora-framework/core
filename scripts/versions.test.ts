import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { linesOfReleases, releasesOf, writeVersions } from "./gen-versions";

const root = join(import.meta.dir, "..");
const lines = (changelog: string) => linesOfReleases(releasesOf(changelog));
const ends = (changelog: string) =>
	Object.fromEntries(lines(changelog).map((row) => [row.line, row.ends]));

/** A project of fixtures, with what the generator and `prepare` read. */
function fixture(changelog: string, version = "27.1.0-rc.1") {
	const copy = mkdtempSync(join(tmpdir(), "afora-versions-"));
	const write = (file: string, text: string) => {
		mkdirSync(dirname(join(copy, file)), { recursive: true });
		writeFileSync(join(copy, file), text);
	};
	const markers = "<!-- versions:start -->\n<!-- versions:end -->\n";
	const manifest = { name: "@afora/core", version };
	write("package.json", `${JSON.stringify(manifest, null, "\t")}\n`);
	write("CHANGELOG.md", changelog);
	write("README.md", markers);
	write("VERSIONING.md", markers);
	write("packages/codegen/src/versions-data.ts", "");
	return copy;
}

const table = (copy: string) =>
	readFileSync(join(copy, "VERSIONING.md"), "utf8");

test("every dated release is in a row (#697)", () => {
	const copy = fixture(
		"## Unreleased\n\n## 28.0.0 — 2028-01-10\n## 27.1.0 — 2027-01-07\n## 27.1.0-rc.4 — 2026-12-26\n## 27.0.0 — 2026-12-01\n## 0.0.13 — 2026-11-16\n",
	);
	writeVersions(copy);
	for (const row of [
		"| 28.0 | 28.0.0 | — |",
		"| 27.1 | 27.1.0 | 2028-04-10 |",
		"| 27.0 | 27.0.0 | 2027-01-07 |",
		"| 0.0 | 0.0.13 | 2026-12-01 |",
	]) {
		expect(table(copy)).toContain(row);
	}
	expect(table(copy)).not.toContain("rc.4");
	expect(writeVersions(copy, true)).toEqual([]);
	rmSync(copy, { recursive: true, force: true });
});

test("a minor ends when the next one ships (#697)", () => {
	const changelog = [
		"## Unreleased",
		"## 27.1.1 — 2027-03-01",
		"## 27.1.0 — 2027-02-01",
		"```md",
		"## 27.9.0 — 2027-02-02",
		"```",
		"## 27.0.0 — 2026-12-01",
		"## 0.0.2 — 2026-10-28",
	].join("\n");
	expect(lines(changelog)).toEqual([
		{ line: "27.1", latest: "27.1.1", ends: null },
		{ line: "27.0", latest: "27.0.0", ends: "2027-02-01" },
		{ line: "0.0", latest: "0.0.2", ends: "2026-12-01" },
	]);
});

test("a beta of the next minor ends no line (#697)", () => {
	const changelog =
		"## 27.1.0-beta.1 — 2026-12-09\n## 27.1.0-rc.4 — 2026-12-26\n## 27.0.0 — 2026-12-01\n";
	expect(ends(changelog)).toEqual({ "27.0": null });
});

test("the last minor of a major ends 3 months after the next major (#697)", () => {
	expect(
		ends(
			"## 28.0.0 — 2027-11-30\n## 27.1.0 — 2027-02-01\n## 27.0.0 — 2026-12-01\n",
		),
	).toEqual({ "28.0": null, "27.1": "2028-02-29", "27.0": "2027-02-01" });
});

/** `bun scripts/release-channel.ts prepare` in `copy`, without git or npm. */
function prepare(
	copy: string,
	{ channel, version, branch, tag, lines = "" }: Record<string, string>,
) {
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(root, "scripts/release-channel.ts"),
			"prepare",
			`--channel=${channel}`,
			`--version=${version}`,
			`--branch=${branch}`,
			"--date=2027-02-01",
			"--no-install",
		],
		{
			cwd: copy,
			env: {
				...process.env,
				TAGS: tag,
				DIST_TAGS: "{}",
				RELEASE_LINES: lines,
				GITHUB_OUTPUT: "",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	expect(run.stderr.toString()).not.toContain("error:");
	expect(run.exitCode).toBe(0);
}

test("prepare leaves the table current (#697)", () => {
	const copy = fixture("## Unreleased\n\n- x\n\n## 27.0.0 — 2026-12-01\n");
	prepare(copy, {
		channel: "stable",
		version: "27.1.0",
		branch: "dev",
		tag: "v27.1.0-rc.1",
	});
	expect(table(copy)).toContain("| 27.1 | 27.1.0 | — |");
	expect(table(copy)).toContain("| 27.0 | 27.0.0 | 2027-02-01 |");
	expect(writeVersions(copy, true)).toEqual([]);
	rmSync(copy, { recursive: true, force: true });
});

// CONTRIBUTING, "Maintenance branches": the heading of the release that ended a
// line is copied to the end of its CHANGELOG, so that its patches know the date
test("a heading copied to the end of a line's CHANGELOG ends it (#697)", () => {
	const copy = fixture(
		"## Unreleased\n\n- x\n\n## 27.2.0 — 2027-02-01\n\n- y\n\n## 28.0.0 — 2028-01-10\n",
		"27.2.0",
	);
	prepare(copy, {
		channel: "patch",
		version: "27.2.1",
		branch: "release/27.2",
		tag: "v27.2.0",
		lines: "27.2",
	});
	expect(table(copy)).toContain("| 27.2 | 27.2.1 | 2028-04-10 |");
	expect(readFileSync(join(copy, "CHANGELOG.md"), "utf8")).toStartWith(
		"## 27.2.1 — 2027-02-01",
	);
	rmSync(copy, { recursive: true, force: true });
});
