import { expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VERSION_LINES } from "../packages/codegen/src/versions-data";
import { linesOfReleases, releasesOf, writeVersions } from "./gen-versions";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const lines = (changelog: string) => linesOfReleases(releasesOf(changelog));
const ends = (changelog: string) =>
	Object.fromEntries(lines(changelog).map((row) => [row.line, row.ends]));

test("every dated release is in a row (#697)", () => {
	const dated = [
		...read("CHANGELOG.md").matchAll(
			/^## (\d+\.\d+)\.\d+ — \d{4}-\d{2}-\d{2}$/gm,
		),
	].map((match) => match[1] as string);
	expect(dated.length).toBeGreaterThan(0);
	expect(VERSION_LINES.map((row) => row.line).sort()).toEqual(
		[...new Set(dated)].sort(),
	);
	expect(writeVersions(root, true)).toEqual([]);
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

test("prepare leaves the table current (#697)", () => {
	const copy = mkdtempSync(join(tmpdir(), "afora-versions-"));
	const files = [
		"package.json",
		"CHANGELOG.md",
		"README.md",
		"VERSIONING.md",
		"packages/codegen/src/versions-data.ts",
		...readdirSync(join(root, "packages"), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.flatMap((entry) =>
				["package.json", "CHANGELOG.md"].map(
					(file) => `packages/${entry.name}/${file}`,
				),
			),
	];
	for (const file of files) {
		mkdirSync(dirname(join(copy, file)), { recursive: true });
		try {
			cpSync(join(root, file), join(copy, file));
		} catch {
			// not every package has a changelog
		}
	}
	const { version } = JSON.parse(read("package.json"));
	const next = "99.0.0-beta.1";
	const stable = version.replace(/-.*$/, "");
	writeFileSync(
		join(copy, "CHANGELOG.md"),
		`## Unreleased\n\n- ${next}\n\n${read("CHANGELOG.md").replace("## Unreleased", "## Earlier")}`,
	);
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(root, "scripts/release-channel.ts"),
			"prepare",
			"--channel",
			"stable",
			"--version",
			stable,
			"--branch",
			"dev",
			"--date",
			"2027-02-01",
			"--no-install",
		],
		{
			cwd: copy,
			env: {
				...process.env,
				TAGS: `v${version}`,
				DIST_TAGS: "{}",
				RELEASE_LINES: "",
				GITHUB_OUTPUT: "",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	expect(run.stderr.toString()).not.toContain("error:");
	expect(run.exitCode).toBe(0);
	const line = stable.split(".").slice(0, 2).join(".");
	expect(readFileSync(join(copy, "VERSIONING.md"), "utf8")).toContain(
		`| ${line} | ${stable} | — |`,
	);
	expect(writeVersions(copy, true)).toEqual([]);
	rmSync(copy, { recursive: true, force: true });
});
