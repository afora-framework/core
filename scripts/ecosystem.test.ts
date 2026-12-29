/**
 * The check of the packages listed in ecosystem.json: the list, the runner, the
 * workflows and the report. No network and no Docker: `bun run test:ecosystem`.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseEcosystem, readEcosystem } from "./ecosystem-list.ts";

const root = join(import.meta.dir, "..");

const entry = {
	name: "some-package",
	repository: "https://github.com/owner/repository",
	ref: "0123456789abcdef0123456789abcdef01234567",
	test: "bun test",
};

const listOf = (...entries: unknown[]) => JSON.stringify({ packages: entries });
const refused = (change: object) => () =>
	parseEcosystem(listOf({ ...entry, ...change }));

describe("ecosystem.json", () => {
	test("the repository's list is valid (#345)", () => {
		const entries = readEcosystem(join(root, "ecosystem.json"));
		expect(entries.map(({ name }) => name)).toEqual(["afora-blog"]);
		expect(parseEcosystem(listOf())).toEqual([]);
		expect(
			parseEcosystem(
				listOf({
					...entry,
					name: "@scope/name",
					ref: "refs/tags/v1.0.0+build",
					directory: "packages/one",
					uses: ["@afora/core"],
					control: "27.1.0-rc.4",
				}),
			),
		).toHaveLength(1);
	});

	test("a branch as ref, an empty test, an unknown key, a directory with .. and a non-GitHub repository are refused (#345)", () => {
		for (const ref of ["main", "refs/heads/main", "v1.0.0", "0123abc"])
			expect(refused({ ref })).toThrow(/some-package.*ref/);
		for (const command of ["", "  ", "bun test\nrm -rf /", undefined])
			expect(refused({ test: command })).toThrow(/some-package.*test/);
		expect(refused({ branch: "main" })).toThrow(/some-package.*branch/);
		for (const directory of ["..", "a/../../b", "/etc", "a\\..\\b", ""])
			expect(refused({ directory })).toThrow(/some-package.*directory/);
		for (const repository of [
			"https://gitlab.com/owner/repository",
			"http://github.com/owner/repository",
			"https://user:token@github.com/owner/repository",
			"https://github.com/owner/repository.git",
			"https://github.com/owner/repository?ref=main",
			"https://github.com/owner/..",
			"git@github.com:owner/repository",
		])
			expect(refused({ repository })).toThrow(/some-package.*repository/);
		expect(refused({ name: "Upper" })).toThrow(/name/);
		expect(refused({ name: "a".repeat(215) })).toThrow(/name/);
		expect(refused({ uses: ["left-pad"] })).toThrow(/some-package.*uses/);
		expect(refused({ control: "latest" })).toThrow(/some-package.*control/);
		expect(() => parseEcosystem(listOf(entry, entry))).toThrow(
			/some-package.*name/,
		);
		expect(() => parseEcosystem('{"packages":[],"more":1}')).toThrow(/more/);
		expect(() => parseEcosystem("[]")).toThrow(/packages/);
		expect(() => parseEcosystem(listOf(null))).toThrow(/entry 0/);
	});
});
