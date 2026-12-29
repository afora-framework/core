import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/main";
import { versionNoticeOf } from "../src/version-notice";
import { VERSION_LINES, type VersionLine } from "../src/versions-data";

const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A project whose spec sits below the `node_modules` of its core. */
function project(version?: string) {
	const root = mkdtempSync(join(tmpdir(), "afora-notice-"));
	made.push(root);
	const app = join(root, "apps/api");
	mkdirSync(app, { recursive: true });
	if (version !== undefined) {
		const core = join(root, "node_modules/@afora/core");
		mkdirSync(core, { recursive: true });
		writeFileSync(join(core, "package.json"), JSON.stringify({ version }));
	}
	return app;
}

const DATA: VersionLine[] = [
	{ line: "27.1", latest: "27.1.0", ends: null },
	{ line: "27.0", latest: "27.0.0", ends: "2027-02-01" },
];

const notice = (version: string | undefined, today: string) =>
	versionNoticeOf(project(version), DATA, today);

test("check says once that a line ended (#697)", async () => {
	expect(notice("27.0.0", "2027-02-02")).toEqual([
		{
			code: "unsupported_core_version",
			path: [],
			message:
				"@afora/core 27.0.0 is on the 27.0 line, which stopped getting fixes on 2027-02-01. See https://github.com/afora-framework/core/blob/main/VERSIONING.md#supported-versions",
		},
	]);

	// through `check`, with the dates this package holds, whichever they are:
	// 0.0.x has ended, and one line has no end date
	const old = VERSION_LINES.find((row) => row.line === "0.0");
	const open = VERSION_LINES.find((row) => row.ends === null);
	if (!old?.ends || !open)
		throw new Error("expected an ended and an open line");
	const checked = async (version: string) => {
		const app = project(version);
		const spec = join(app, "afora.json");
		writeFileSync(
			spec,
			JSON.stringify({
				version: 1,
				name: "blog",
				entities: { Post: { fields: { title: "text" } } },
			}),
		);
		const warnings: { code: string; message: string }[] = [];
		const code = await main(["check", spec], {
			reporter: (event) => {
				if (event.kind === "warnings") warnings.push(...event.warnings);
			},
		});
		const told = warnings.filter(
			(each) => each.code === "unsupported_core_version",
		);
		return { code, told };
	};
	const ended = await checked(old.latest);
	const current = await checked(open.latest);
	expect(ended.told).toHaveLength(1);
	expect(ended.told[0]?.message).toContain(
		`stopped getting fixes on ${old.ends}`,
	);
	expect(current.told).toEqual([]);
	// the warning changes no exit code
	expect([ended.code, current.code]).toEqual([0, 0]);
});

test("check is quiet for a supported version (#697)", () => {
	expect(notice("27.1.3", "2030-01-01")).toEqual([]);
	// a line newer than this table
	expect(notice("27.2.0-beta.1", "2030-01-01")).toEqual([]);
});

test("an end ahead is announced (#697)", () => {
	for (const today of ["2027-01-01", "2027-02-01"]) {
		expect(notice("27.0.0", today)[0]?.message).toContain(
			"which gets fixes until 2027-02-01.",
		);
	}
});

test("no core installed says nothing (#697)", () => {
	expect(notice(undefined, "2030-01-01")).toEqual([]);
	expect(notice("not a version", "2030-01-01")).toEqual([]);
	const app = project("27.0.0");
	writeFileSync(join(app, "../../node_modules/@afora/core/package.json"), "{");
	expect(versionNoticeOf(app, DATA, "2030-01-01")).toEqual([]);
});
