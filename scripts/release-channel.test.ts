import { describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	changelogSection,
	channelOf,
	datedChangelog,
	distTagsOf,
	isSemverRange,
	linesOf,
	nextVersion,
	packageIssues,
	parseVersion,
	peerRangeOf,
	pinOf,
	pinWorkspaceRanges,
	preparedVersion,
	setVersion,
	templateManifestsOf,
	touchesNext,
} from "./release-channel.ts";

describe("parseVersion", () => {
	test("accepts the scheme of VERSIONING.md", () => {
		expect(parseVersion("0.0.13")?.kind).toBe("zero");
		expect(parseVersion("27.0.0")?.kind).toBe("stable");
		expect(parseVersion("27.1.0-alpha.42")?.kind).toBe("alpha");
		expect(parseVersion("27.1.0-beta.1")?.kind).toBe("beta");
		expect(parseVersion("27.0.0-rc.1")?.kind).toBe("rc");
		expect(parseVersion("100.2.3")).toEqual({
			major: 100,
			minor: 2,
			patch: 3,
			kind: "stable",
		});
	});

	test("refuses what is outside it", () => {
		for (const version of [
			"1.0.0",
			"26.0.0",
			"0.1.0",
			"0.0.1-rc.1",
			"27.0.0-gamma.1",
			"27.0.0-rc",
			"27.01.0",
			"v27.0.0",
		]) {
			expect(parseVersion(version)).toBeUndefined();
		}
		expect(() =>
			channelOf({ version: "1.0.0", branch: "main", tagExists: false }),
		).toThrow("not in the scheme");
	});
});

describe("channelOf on main", () => {
	const main = (version: string, latest = "0.0.13", tagExists = false) =>
		channelOf({ version, branch: "main", distTags: { latest }, tagExists });

	test("0.0.N and stable go to latest, marked latest, with the bench", () => {
		for (const version of ["0.0.14", "27.0.0"]) {
			expect(main(version)).toMatchObject({
				publish: true,
				distTag: "latest",
				prerelease: false,
				makeLatest: true,
				gitRelease: true,
				bench: true,
			});
		}
	});

	test("rc goes to rc, a prerelease, with the bench", () => {
		expect(main("27.0.0-rc.1")).toMatchObject({
			publish: true,
			distTag: "rc",
			prerelease: true,
			makeLatest: false,
			gitRelease: true,
			bench: true,
		});
	});

	test("beta goes to beta, a prerelease, without the bench", () => {
		expect(main("27.1.0-beta.2")).toMatchObject({
			publish: true,
			distTag: "beta",
			prerelease: true,
			makeLatest: false,
			gitRelease: true,
			bench: false,
		});
	});

	test("alpha is refused: only dev publishes it", () => {
		expect(() => main("27.1.0-alpha.3")).toThrow("only dev publishes");
	});

	test("a released version publishes nothing", () => {
		expect(main("27.0.0", "0.0.13", true)).toMatchObject({
			publish: false,
			gitRelease: false,
		});
	});

	test("latest never moves backwards", () => {
		expect(() => main("27.0.0", "27.1.0")).toThrow("behind 27.1.0");
		expect(() => main("0.0.12")).toThrow("behind 0.0.13");
	});

	test("the latest guard applies only to latest", () => {
		expect(main("27.0.0-rc.1", "27.1.0").distTag).toBe("rc");
		expect(main("27.1.0-beta.1", "27.2.0").distTag).toBe("beta");
	});

	test("rc and beta never move backwards either", () => {
		const at = (version: string, distTags: Record<string, string>) =>
			channelOf({ version, branch: "main", distTags, tagExists: false });
		expect(() => at("27.1.0-rc.1", { rc: "27.1.0-rc.2" })).toThrow(
			"behind 27.1.0-rc.2, the rc on npm",
		);
		expect(() => at("27.1.0-beta.1", { beta: "27.2.0-beta.1" })).toThrow(
			"the beta on npm",
		);
		expect(at("27.1.0-rc.3", { rc: "27.1.0-rc.2" }).distTag).toBe("rc");
	});

	test("the first publish has no latest to compare with", () => {
		expect(
			channelOf({ version: "27.0.0", branch: "main", tagExists: false })
				.distTag,
		).toBe("latest");
	});
});

describe("channelOf on release/<YY>.<m>", () => {
	const release = (
		version: string,
		latest: string,
		tagExists = false,
		distTags: Record<string, string> = {},
	) =>
		channelOf({
			version,
			branch: "release/27.0",
			distTags: { latest, ...distTags },
			tagExists,
		});

	test("a patch at or above latest goes to latest", () => {
		expect(release("27.0.1", "27.0.0")).toMatchObject({
			publish: true,
			distTag: "latest",
			prerelease: false,
			makeLatest: true,
			gitRelease: true,
		});
	});

	test("a patch below latest goes to the tag of its line, not marked latest", () => {
		expect(release("27.0.3", "27.1.0")).toMatchObject({
			publish: true,
			distTag: "release-27.0",
			prerelease: false,
			makeLatest: false,
			gitRelease: true,
			bench: false,
		});
	});

	test("an rc of a patch goes to the tag of its line, without the bench", () => {
		for (const latest of ["27.0.0", "27.1.0"]) {
			expect(release("27.0.4-rc.1", latest)).toMatchObject({
				distTag: "release-27.0",
				prerelease: true,
				makeLatest: false,
				gitRelease: true,
				bench: false,
			});
		}
	});

	test("the tag of the line never moves backwards", () => {
		expect(() =>
			release("27.0.2", "27.1.0", false, { "release-27.0": "27.0.3" }),
		).toThrow("behind 27.0.3, the release-27.0 on npm");
	});

	test("a candidate of x.y.0 goes to rc, a prerelease, with the bench", () => {
		expect(
			release("27.0.0-rc.7", "0.0.13", false, { rc: "27.0.0-rc.6" }),
		).toMatchObject({
			publish: true,
			distTag: "rc",
			prerelease: true,
			makeLatest: false,
			gitRelease: true,
			bench: true,
		});
		// rc held by a version of another channel is taken over
		expect(
			release("27.0.0-rc.7", "0.0.13", false, { rc: "27.0.0-alpha.3" }).distTag,
		).toBe("rc");
	});

	test("a candidate of x.y.0 behind the rc on npm goes to the tag of its line", () => {
		expect(
			release("27.0.0-rc.8", "0.0.13", false, { rc: "27.1.0-rc.1" }),
		).toMatchObject({
			distTag: "release-27.0",
			prerelease: true,
			bench: false,
		});
	});

	test("x.y.0 goes to latest, or to the tag of its line when behind", () => {
		expect(
			release("27.0.0", "0.0.13", false, { rc: "27.0.0-rc.7" }),
		).toMatchObject({
			distTag: "latest",
			prerelease: false,
			makeLatest: true,
			bench: true,
		});
		expect(release("27.0.0", "27.1.0").distTag).toBe("release-27.0");
	});

	test("another major is refused", () => {
		expect(() => release("28.0.1", "27.0.0")).toThrow(
			"only versions of its line",
		);
	});

	test("alpha, beta and 0.0.N are refused", () => {
		expect(() => release("27.0.1-alpha.1", "27.0.0")).toThrow(
			"publishes stable and rc",
		);
		expect(() => release("27.0.1-beta.1", "27.0.0")).toThrow(
			"publishes stable and rc",
		);
		expect(() => release("0.0.14", "0.0.13")).toThrow(
			"only versions of its line",
		);
	});

	test("a version of another line is refused", () => {
		expect(() => release("27.1.1", "27.0.0")).toThrow(
			"release/27.0 publishes only versions of its line, 27.0.<patch>, not 27.1.1",
		);
	});

	test("a released version publishes nothing", () => {
		expect(release("27.0.1", "27.1.0", true).publish).toBe(false);
	});
});

describe("channelOf on dev", () => {
	test("alpha goes to next, with no git tag nor GitHub release", () => {
		expect(
			channelOf({
				version: "27.0.0-alpha.7",
				branch: "dev",
				distTags: { latest: "0.0.13" },
				tagExists: false,
			}),
		).toEqual({
			publish: true,
			distTag: "next",
			prerelease: true,
			makeLatest: false,
			gitRelease: false,
			bench: false,
			reason: "27.0.0-alpha.7 goes to next",
		});
	});

	test("anything but alpha is refused", () => {
		for (const version of [
			"0.0.14",
			"27.0.0",
			"27.0.0-beta.1",
			"27.0.0-rc.1",
		]) {
			expect(() =>
				channelOf({ version, branch: "dev", tagExists: false }),
			).toThrow("only the Next");
		}
	});
});

test("channelOf refuses other branches", () => {
	for (const branch of [
		"feat/x",
		"release/27",
		"release/27.0.1",
		"bench-results/now",
	]) {
		expect(() =>
			channelOf({ version: "27.0.0", branch, tagExists: false }),
		).toThrow("releases come from");
	}
});

test("linesOf reads the release branches of git ls-remote", () => {
	expect(
		linesOf(
			[
				"a1\trefs/heads/release/27.0",
				"b2\trefs/heads/release/28.3",
				"c3\trefs/heads/release/27",
				"d4\trefs/heads/release/27.0.1",
				"",
			].join("\n"),
		),
	).toEqual(["27.0", "28.3"]);
});

describe("nextVersion", () => {
	test("the base is package.json without its prerelease", () => {
		expect(
			nextVersion({ pkgVersion: "27.0.0-rc.1", stableTags: [], run: 12 }),
		).toBe("27.0.0-alpha.12");
		expect(
			nextVersion({ pkgVersion: "27.1.0", stableTags: ["v27.0.0"], run: 3 }),
		).toBe("27.1.0-alpha.3");
	});

	test("a base released as stable raises the minor", () => {
		expect(
			nextVersion({ pkgVersion: "27.0.0", stableTags: ["v27.0.0"], run: 40 }),
		).toBe("27.1.0-alpha.40");
		expect(
			nextVersion({
				pkgVersion: "27.0.2",
				stableTags: ["27.0.2", "v27.1.0"],
				run: 41,
			}),
		).toBe("27.2.0-alpha.41");
	});

	test("a line with a release branch raises the minor", () => {
		expect(
			nextVersion({
				pkgVersion: "27.0.0-rc.6",
				stableTags: [],
				run: 50,
				lines: ["27.0"],
			}),
		).toBe("27.1.0-alpha.50");
		expect(
			nextVersion({
				pkgVersion: "27.1.0-beta.1",
				stableTags: ["v27.0.0"],
				run: 51,
				lines: ["27.0"],
			}),
		).toBe("27.1.0-alpha.51");
		expect(
			nextVersion({
				pkgVersion: "27.0.0-rc.6",
				stableTags: [],
				run: 52,
				lines: ["26.9"],
			}),
		).toBe("27.0.0-alpha.52");
	});

	test("0.0.N has no Next", () => {
		expect(() =>
			nextVersion({ pkgVersion: "0.0.13", stableTags: [], run: 1 }),
		).toThrow("needs a <YY>");
	});
});

test("touchesNext: src, packages/*/src, packages/*/templates and package.json only", () => {
	expect(touchesNext(["src/index.ts"])).toBe(true);
	expect(touchesNext(["packages/hono/src/index.ts"])).toBe(true);
	// The templates of create-afora are published files too (#320).
	expect(
		touchesNext(["packages/create-afora/templates/memory/afora.json"]),
	).toBe(true);
	expect(touchesNext(["package.json"])).toBe(true);
	expect(touchesNext(["docs/runtime.md", "README.md", "CHANGELOG.md"])).toBe(
		false,
	);
	expect(
		touchesNext(["packages/hono/README.md", "packages/hono/package.json"]),
	).toBe(false);
	expect(touchesNext([])).toBe(false);
});

describe("packageIssues", () => {
	const pkg = (version: string, corePeer?: string) => ({
		name: "@afora/hono",
		version,
		corePeer,
	});

	test("every package shares the version", () => {
		expect(packageIssues("27.0.0", [pkg("27.0.0", ">=27.0.0")])).toEqual([]);
		expect(packageIssues("27.0.1", [pkg("27.0.0")])).toEqual([
			"@afora/hono is at 27.0.0, not 27.0.1",
		]);
	});

	test("every peer range accepts the version", () => {
		expect(packageIssues("27.0.0", [pkg("27.0.0", ">=27.0.0-rc.1")])).toEqual(
			[],
		);
		expect(
			packageIssues("27.1.0-rc.1", [pkg("27.1.0-rc.1", ">=27.0.0")]),
		).toEqual([
			"@afora/hono needs @afora/core >=27.0.0, which 27.1.0-rc.1 does not satisfy",
		]);
		expect(
			packageIssues("27.1.0-rc.1", [pkg("27.1.0-rc.1", ">=27.0.0")], {
				peers: false,
			}),
		).toEqual([]);
	});
});

describe("setVersion", () => {
	test("raises the peer range on every other @afora package, one added later included", () => {
		const root = mkdtempSync(join(tmpdir(), "release-channel-"));
		const copy = (dir: string, json: object) => {
			mkdirSync(join(root, dir), { recursive: true });
			writeFileSync(
				join(root, dir, "package.json"),
				`${JSON.stringify(json, null, "\t")}\n`,
			);
		};
		const manifest = (dir: string) =>
			JSON.parse(
				readFileSync(join(import.meta.dir, "..", dir, "package.json"), "utf8"),
			);
		const dirs = [
			".",
			...readdirSync(join(import.meta.dir, "../packages"), {
				withFileTypes: true,
			})
				.filter((entry) => entry.isDirectory())
				.map((entry) => `packages/${entry.name}`),
		].filter((dir) =>
			existsSync(join(import.meta.dir, "..", dir, "package.json")),
		);
		for (const dir of dirs) copy(dir, manifest(dir));
		copy("packages/later", {
			name: "@afora/later",
			version: "27.2.0-beta.7",
			peerDependencies: {
				"@afora/store": ">=27.2.0-beta.7",
				typebox: "^1",
			},
		});
		setVersion("27.3.0-beta.1", root);
		const ranges = [...dirs, "packages/later"].flatMap((dir) =>
			Object.entries(
				(JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"))
					.peerDependencies ?? {}) as Record<string, string>,
			).filter(([name]) => name.startsWith("@afora/")),
		);
		expect(ranges.map(([name]) => name)).toContain("@afora/payments");
		expect(ranges.filter(([, range]) => range !== ">=27.3.0-beta.1")).toEqual(
			[],
		);
	});

	const fixture = () => {
		const root = mkdtempSync(join(tmpdir(), "release-channel-"));
		const write = (dir: string, json: object) => {
			mkdirSync(dir, { recursive: true });
			writeFileSync(
				join(dir, "package.json"),
				`${JSON.stringify(json, null, "\t")}\n`,
			);
		};
		write(root, {
			name: "@afora/core",
			version: "27.0.0-rc.1",
			peerDependencies: { typebox: "^1" },
		});
		write(join(root, "packages/hono"), {
			name: "@afora/hono",
			version: "27.0.0-rc.1",
			devDependencies: { "@afora/core": "workspace:*" },
			peerDependencies: {
				hono: "^4.13.14",
				"@afora/core": ">=27.0.0-rc.1",
				typebox: "^1",
			},
		});
		write(join(root, "packages/mcp"), {
			name: "@afora/mcp",
			version: "27.0.0-rc.1",
			dependencies: { "@afora/codegen": "workspace:*" },
			peerDependencies: { "@afora/core": ">=27.0.0-rc.1" },
		});
		return root;
	};
	const read = (root: string, dir = ".") =>
		JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));

	test("a prerelease writes the version and peers >=<version>", () => {
		const root = fixture();
		expect(setVersion("27.1.0-alpha.9", root)).toHaveLength(3);
		expect(read(root).version).toBe("27.1.0-alpha.9");
		expect(read(root).peerDependencies).toEqual({ typebox: "^1" });
		const hono = read(root, "packages/hono");
		expect(hono.version).toBe("27.1.0-alpha.9");
		expect(hono.peerDependencies).toEqual({
			hono: "^4.13.14",
			"@afora/core": ">=27.1.0-alpha.9",
			typebox: "^1",
		});
		expect(hono.devDependencies["@afora/core"]).toBe("workspace:*");
		expect(read(root, "packages/mcp").peerDependencies["@afora/core"]).toBe(
			">=27.1.0-alpha.9",
		);
		expect(read(root, "packages/mcp").dependencies["@afora/codegen"]).toBe(
			"workspace:*",
		);
	});

	test("rc to stable: the peers become ^<version>, within the major", () => {
		const root = fixture();
		setVersion("27.0.0", root);
		expect(read(root).version).toBe("27.0.0");
		const hono = read(root, "packages/hono");
		expect(hono).toMatchObject({
			version: "27.0.0",
			peerDependencies: { "@afora/core": "^27.0.0" },
		});
		expect(packageIssues("27.0.0", [{ ...hono, corePeer: "^27.0.0" }])).toEqual(
			[],
		);
		expect(Bun.semver.satisfies("28.0.0", "^27.0.0")).toBe(false);
		expect(Bun.semver.satisfies("27.3.1", "^27.0.0")).toBe(true);
	});

	test("peerRangeOf", () => {
		expect(peerRangeOf("27.1.2")).toBe("^27.1.2");
		expect(peerRangeOf("27.1.0-rc.1")).toBe(">=27.1.0-rc.1");
		expect(peerRangeOf("27.1.0-alpha.4")).toBe(">=27.1.0-alpha.4");
		expect(peerRangeOf("0.0.14")).toBe(">=0.0.14");
	});

	test("the rest of each file is left as it is", () => {
		const root = fixture();
		const before = readFileSync(
			join(root, "packages/hono/package.json"),
			"utf8",
		);
		setVersion("27.0.0-beta.1", root);
		const after = readFileSync(
			join(root, "packages/hono/package.json"),
			"utf8",
		);
		expect(after).toBe(
			before
				.replace('"version": "27.0.0-rc.1"', '"version": "27.0.0-beta.1"')
				.replace('">=27.0.0-rc.1"', '">=27.0.0-beta.1"'),
		);
	});

	test("a version outside the scheme is refused", () => {
		expect(() => setVersion("1.2.3", fixture())).toThrow("not in the scheme");
	});

	test("the @afora/* versions of the templates of create-afora follow the release (#320)", () => {
		const root = fixture();
		const dir = join(root, "packages/create-afora");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "package.json"),
			`${JSON.stringify({ name: "create-afora", version: "27.0.0-rc.1" }, null, "\t")}\n`,
		);
		const template = join(dir, "templates/drizzle");
		mkdirSync(template, { recursive: true });
		const manifest = {
			name: "afora-app",
			version: "0.1.0",
			dependencies: {
				"@afora/core": "27.0.0-rc.1",
				"@afora/drizzle": "27.0.0-rc.1",
				"drizzle-orm": "^0.45.4",
			},
			devDependencies: {
				"@afora/cli": "27.0.0-rc.1",
				// The $schema of afora.json resolves through it under pnpm.
				"@afora/codegen": "27.0.0-rc.1",
				"drizzle-kit": "^0.31.11",
			},
			afora: {
				providers: [
					{
						name: "sqlite",
						module: "@afora/drizzle",
						export: "drizzleProvider",
					},
				],
			},
		};
		const before = `${JSON.stringify(manifest, null, "\t")}\n`;
		writeFileSync(join(template, "package.json"), before);
		// A directory of templates without a package.json is left alone.
		mkdirSync(join(dir, "templates/empty"));

		const written = setVersion("27.1.0-beta.3", root);
		expect(written).toContain(join(template, "package.json"));
		const after = readFileSync(join(template, "package.json"), "utf8");
		expect(after).toBe(before.replaceAll('"27.0.0-rc.1"', '"27.1.0-beta.3"'));
		// The template keeps its own version, its other dependencies and its "afora" field.
		expect(JSON.parse(after)).toMatchObject({
			version: "0.1.0",
			dependencies: { "drizzle-orm": "^0.45.4" },
			devDependencies: {
				"@afora/cli": "27.1.0-beta.3",
				"@afora/codegen": "27.1.0-beta.3",
				"drizzle-kit": "^0.31.11",
			},
			afora: manifest.afora,
		});
		expect(read(root, "packages/create-afora").version).toBe("27.1.0-beta.3");

		// A stable release gives ^<version>, as pinWorkspaceRanges does.
		setVersion("27.1.0", root);
		expect(
			JSON.parse(readFileSync(join(template, "package.json"), "utf8"))
				.dependencies,
		).toEqual({
			"@afora/core": "^27.1.0",
			"@afora/drizzle": "^27.1.0",
			"drizzle-orm": "^0.45.4",
		});
		// Nothing to change: the file is not written again.
		expect(setVersion("27.1.0", root)).not.toContain(
			join(template, "package.json"),
		);
	});

	test("the templates of this repository name the version of package.json (#320)", () => {
		const version = JSON.parse(
			readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
		).version;
		const paths = templateManifestsOf(join(import.meta.dir, ".."));
		expect(paths.length).toBeGreaterThanOrEqual(3);
		for (const path of paths) {
			const manifest = JSON.parse(readFileSync(path, "utf8"));
			const ranges = Object.entries({
				...manifest.dependencies,
				...manifest.devDependencies,
			}).filter(([name]) => name.startsWith("@afora/"));
			expect(ranges.length, path).toBeGreaterThan(0);
			for (const [name, range] of ranges)
				expect(range, `${path}: ${name}`).toBe(pinOf(version));
		}
	});
});

describe("dist-tags", () => {
	test("isSemverRange follows what npm refuses as a dist-tag", () => {
		for (const range of [
			"v27.0",
			"27",
			"27.0",
			"x",
			"*",
			"^1",
			">=2",
			"~1.2",
			"",
		]) {
			expect(isSemverRange(range)).toBe(true);
		}
		for (const tag of ["latest", "next", "beta", "rc", "release-27.0"]) {
			expect(isSemverRange(tag)).toBe(false);
		}
	});

	test("no dist-tag produced is a semver range", () => {
		const cases: [string, string, Record<string, string>][] = [
			["0.0.14", "main", { latest: "0.0.13" }],
			["27.0.0", "main", { latest: "0.0.13" }],
			["27.0.0-rc.1", "main", {}],
			["27.1.0-beta.1", "main", {}],
			["27.1.0-alpha.3", "dev", {}],
			["27.0.1", "release/27.0", { latest: "27.0.0" }],
			["27.0.2", "release/27.0", { latest: "27.1.0" }],
			["27.0.2-rc.1", "release/27.0", { latest: "27.1.0" }],
		];
		for (const [version, branch, distTags] of cases) {
			const { distTag } = channelOf({
				version,
				branch,
				distTags,
				tagExists: false,
			});
			expect(isSemverRange(distTag)).toBe(false);
		}
	});

	test("next is taken over from a version of another channel", () => {
		expect(
			channelOf({
				version: "27.0.0-alpha.3",
				branch: "dev",
				distTags: { next: "27.0.0-rc.1" },
				tagExists: false,
			}).distTag,
		).toBe("next");
		expect(() =>
			channelOf({
				version: "27.0.0-alpha.3",
				branch: "dev",
				distTags: { next: "27.0.0-alpha.9" },
				tagExists: false,
			}),
		).toThrow("behind 27.0.0-alpha.9, the next on npm");
	});

	const result = (exitCode: number, stdout: string, stderr = "") => ({
		exitCode,
		stdout,
		stderr,
	});

	test("distTagsOf reads the dist-tags", () => {
		expect(
			distTagsOf(result(0, '{"latest":"0.0.13","rc":"27.0.0-rc.1"}')),
		).toEqual({ latest: "0.0.13", rc: "27.0.0-rc.1" });
	});

	test("distTagsOf: only E404 means no dist-tags", () => {
		expect(
			distTagsOf(
				result(
					1,
					'{"error":{"code":"E404","summary":"Not Found"}}',
					"npm error code E404",
				),
			),
		).toEqual({});
	});

	test("distTagsOf: any other failure throws", () => {
		expect(() => distTagsOf(result(1, "", "npm error code ETIMEDOUT"))).toThrow(
			"npm view failed (exit 1): npm error code ETIMEDOUT",
		);
		expect(() => distTagsOf(result(1, "", "npm error code E500"))).toThrow(
			"npm view failed",
		);
		expect(() => distTagsOf(result(0, "<html>"))).toThrow("no JSON");
		expect(() => distTagsOf(result(0, '"0.0.13"'))).toThrow("no dist-tags");
	});
});

describe("preparedVersion", () => {
	const DIST_TAGS = { latest: "0.0.13", rc: "27.0.0-rc.1" };
	const TAGS = ["v0.0.12", "v0.0.13", "v27.0.0-rc.1"];
	const prepare = (
		channel: string,
		pkgVersion: string,
		{
			tags = TAGS,
			distTags = DIST_TAGS as Record<string, string>,
			branch = "dev",
			explicit,
			unreleased = false,
			lines = [],
		}: {
			tags?: string[];
			distTags?: Record<string, string>;
			branch?: string;
			explicit?: string;
			/** package.json holds a version never published (by default, it is tagged). */
			unreleased?: boolean;
			lines?: string[];
		} = {},
	) =>
		preparedVersion({
			channel,
			pkgVersion,
			tags: unreleased ? tags : [...tags, `v${pkgVersion}`],
			distTags,
			branch,
			explicit,
			lines,
		});
	const version = (...args: Parameters<typeof prepare>) =>
		prepare(...args).version;

	test("rc: the next candidate of the same target", () => {
		const prepared = prepare("rc", "27.0.0-rc.1");
		expect(prepared.version).toBe("27.0.0-rc.2");
		expect(prepared.publishBranch).toBe("main");
		expect(prepared.channel).toMatchObject({ publish: true, distTag: "rc" });
		expect(
			version("rc", "27.0.0-rc.9", {
				tags: [...TAGS, "v27.0.0-rc.9"],
				distTags: { latest: "0.0.13", rc: "27.0.0-rc.9" },
			}),
		).toBe("27.0.0-rc.10");
	});

	test("rc: the first candidate when the version is not an rc of the target", () => {
		expect(version("rc", "27.1.0-beta.2")).toBe("27.1.0-rc.1");
		// an unreleased stable in package.json: its rc would go backwards
		expect(() =>
			prepare("rc", "27.1.0", { unreleased: true, explicit: "27.1.0-rc.1" }),
		).toThrow("is not after 27.1.0");
	});

	test("rc: a target released as stable moves to the next minor", () => {
		const tags = [...TAGS, "v27.0.0", "v27.1.0"];
		const distTags = { latest: "27.1.0", rc: "27.0.0-rc.3" };
		expect(version("rc", "27.0.0", { tags, distTags })).toBe("27.2.0-rc.1");
		expect(version("rc", "27.0.0-rc.3", { tags, distTags })).toBe(
			"27.2.0-rc.1",
		);
	});

	test("beta: the same scheme with -beta.<n>", () => {
		expect(version("beta", "27.1.0-beta.1")).toBe("27.1.0-beta.2");
		expect(version("beta", "27.1.0-alpha.3")).toBe("27.1.0-beta.1");
		expect(
			version("beta", "27.0.0", {
				tags: [...TAGS, "v27.0.0"],
				distTags: { latest: "27.0.0" },
			}),
		).toBe("27.1.0-beta.1");
		expect(prepare("beta", "27.1.0-beta.1").channel.distTag).toBe("beta");
	});

	test("beta: refused after an rc of the same target", () => {
		expect(() => prepare("beta", "27.0.0-rc.1")).toThrow(
			"already an rc of 27.0.0",
		);
		expect(() =>
			prepare("beta", "27.0.0-rc.1", { explicit: "27.0.0-beta.5" }),
		).toThrow("already an rc of 27.0.0");
	});

	test("stable: the prerelease stripped", () => {
		const prepared = prepare("stable", "27.0.0-rc.3", {
			tags: [...TAGS, "v27.0.0-rc.3"],
		});
		expect(prepared.version).toBe("27.0.0");
		expect(prepared.channel).toMatchObject({
			distTag: "latest",
			makeLatest: true,
		});
		expect(version("stable", "27.1.0-beta.2")).toBe("27.1.0");
	});

	test("stable: refused for a version that is not a prerelease", () => {
		expect(() => prepare("stable", "27.0.0")).toThrow("is not a prerelease");
		expect(() => prepare("stable", "0.0.13")).toThrow("is not a prerelease");
	});

	test("stable: refused when the stable already exists", () => {
		expect(() =>
			prepare("stable", "27.0.0-rc.3", { tags: [...TAGS, "v27.0.0"] }),
		).toThrow("27.0.0 is already released as stable");
	});

	test("patch: the next patch of the line of the release branch", () => {
		const tags = [...TAGS, "v27.0.0", "v27.0.1"];
		const prepared = prepare("patch", "27.0.1", {
			tags,
			distTags: { latest: "27.0.1" },
			branch: "release/27.0",
		});
		expect(prepared).toMatchObject({
			version: "27.0.2",
			publishBranch: "release/27.0",
			channel: { distTag: "latest" },
		});
		expect(
			version("patch", "27.0.0", {
				tags: [...TAGS, "v27.0.0"],
				distTags: { latest: "27.0.0" },
				branch: "release/27.0",
			}),
		).toBe("27.0.1");
		// behind latest: the tag of the line
		expect(
			prepare("patch", "27.0.1", {
				tags,
				distTags: { latest: "27.1.0" },
				branch: "release/27.0",
			}).channel.distTag,
		).toBe("release-27.0");
		// the rc of a patch becomes that patch
		expect(
			version("patch", "27.0.2-rc.1", {
				tags,
				distTags: { latest: "27.0.1" },
				branch: "release/27.0",
			}),
		).toBe("27.0.2");
	});

	test("patch: only on release/<YY>.<minor>, of its line", () => {
		expect(() => prepare("patch", "27.0.1")).toThrow(
			"a patch is prepared on release/<YY>.<minor>, not on dev",
		);
		expect(() =>
			prepare("patch", "27.1.0", { branch: "release/27.0" }),
		).toThrow("not of the line 27.0");
		expect(() =>
			prepare("patch", "27.0.1-beta.1", { branch: "release/27.0" }),
		).toThrow("holds stable and rc versions");
	});

	test("beta only on dev; rc and stable on dev or release/<YY>.<minor>", () => {
		for (const channel of ["rc", "beta", "stable"]) {
			expect(() => prepare(channel, "27.0.0-rc.1", { branch: "main" })).toThrow(
				"is prepared on dev",
			);
		}
		expect(() =>
			prepare("beta", "27.0.0-rc.1", { branch: "release/27.0" }),
		).toThrow("the channel beta is prepared on dev");
	});

	describe("a line with a release branch", () => {
		const onLine = {
			branch: "release/27.0",
			tags: [...TAGS, "v27.0.0-rc.6"],
			distTags: { latest: "0.0.13", rc: "27.0.0-rc.6" },
			lines: ["27.0"],
		};

		test("rc: the next candidate, published by the branch to rc", () => {
			const prepared = prepare("rc", "27.0.0-rc.6", onLine);
			expect(prepared).toMatchObject({
				version: "27.0.0-rc.7",
				publishBranch: "release/27.0",
				channel: { distTag: "rc", prerelease: true },
			});
		});

		test("stable: the prerelease stripped, to latest", () => {
			expect(prepare("stable", "27.0.0-rc.6", onLine)).toMatchObject({
				version: "27.0.0",
				publishBranch: "release/27.0",
				channel: { distTag: "latest", makeLatest: true },
			});
		});

		test("rc after a stable: the candidate of the next patch, never a minor", () => {
			expect(
				prepare("rc", "27.0.0", {
					...onLine,
					tags: [...onLine.tags, "v27.0.0"],
					distTags: { latest: "27.0.0", rc: "27.0.0-rc.6" },
				}),
			).toMatchObject({
				version: "27.0.1-rc.1",
				channel: { distTag: "release-27.0" },
			});
		});

		test("rc of another line is refused on the branch", () => {
			expect(() =>
				prepare("rc", "27.1.0-beta.1", { ...onLine, unreleased: false }),
			).toThrow("not of the line 27.0");
		});

		test("dev moves on to the next minor", () => {
			const dev = { ...onLine, branch: "dev" };
			expect(prepare("beta", "27.0.0-rc.6", dev)).toMatchObject({
				version: "27.1.0-beta.1",
				publishBranch: "main",
				channel: { distTag: "beta" },
			});
			expect(version("rc", "27.0.0-rc.6", dev)).toBe("27.1.0-rc.1");
		});

		test("dev prepares nothing of the line", () => {
			const dev = { ...onLine, branch: "dev" };
			expect(() => prepare("stable", "27.0.0-rc.6", dev)).toThrow(
				"the line 27.0 has its branch release/27.0: prepare 27.0.0 there, not on dev",
			);
			expect(() =>
				prepare("rc", "27.0.0-rc.6", { ...dev, explicit: "27.0.0-rc.7" }),
			).toThrow("has its branch release/27.0");
		});
	});

	test("an unknown channel is refused", () => {
		expect(() => prepare("next", "27.0.0-rc.1")).toThrow(
			'the channel is one of rc, beta, stable, patch, not "next"',
		);
		expect(() => prepare("", "27.0.0-rc.1")).toThrow("the channel is one of");
	});

	test("rc and beta need a <YY> version to start from", () => {
		expect(() => prepare("rc", "0.0.13")).toThrow("pass --version");
		expect(version("rc", "0.0.13", { explicit: "27.0.0-rc.2" })).toBe(
			"27.0.0-rc.2",
		);
	});

	test("explicit: used as given when it passes the checks", () => {
		expect(version("rc", "27.0.0-rc.1", { explicit: "27.0.0-rc.4" })).toBe(
			"27.0.0-rc.4",
		);
		expect(version("rc", "27.0.0-rc.1", { explicit: " " })).toBe("27.0.0-rc.2");
		expect(version("stable", "27.0.0-rc.1", { explicit: "27.0.0" })).toBe(
			"27.0.0",
		);
		expect(
			version("patch", "27.0.1", {
				tags: [...TAGS, "v27.0.0", "v27.0.1"],
				distTags: { latest: "27.0.1" },
				branch: "release/27.0",
				explicit: "27.0.2-rc.1",
			}),
		).toBe("27.0.2-rc.1");
	});

	test("explicit: outside the scheme or of another channel", () => {
		expect(() => prepare("rc", "27.0.0-rc.1", { explicit: "1.2.3" })).toThrow(
			"not in the scheme",
		);
		expect(() =>
			prepare("rc", "27.0.0-rc.1", { explicit: "27.0.0-beta.2" }),
		).toThrow("not a version of the channel rc");
		expect(() =>
			prepare("stable", "27.0.0-rc.1", { explicit: "27.1.0-rc.1" }),
		).toThrow("not a version of the channel stable");
		expect(() =>
			prepare("beta", "27.0.0-rc.1", { explicit: "27.1.0-alpha.3" }),
		).toThrow("not a version of the channel beta");
	});

	test("explicit: channelOf rules of the branch that publishes it", () => {
		expect(() =>
			prepare("patch", "27.0.1", {
				tags: [...TAGS, "v27.0.0", "v27.0.1"],
				branch: "release/27.0",
				explicit: "27.1.0",
			}),
		).toThrow("publishes only versions of its line");
	});

	test("explicit: never backwards", () => {
		expect(() =>
			prepare("rc", "27.0.0-rc.3", { explicit: "27.0.0-rc.2" }),
		).toThrow("is not after 27.0.0-rc.3");
		expect(() =>
			prepare("rc", "27.0.0-rc.3", { explicit: "27.0.0-rc.3" }),
		).toThrow("is not after 27.0.0-rc.3");
		// a dist-tag ahead of package.json
		expect(() =>
			prepare("rc", "27.0.0-rc.1", {
				distTags: { latest: "0.0.13", rc: "27.0.0-rc.5" },
				explicit: "27.0.0-rc.3",
			}),
		).toThrow("behind 27.0.0-rc.5, the rc on npm");
		expect(() =>
			prepare("stable", "27.0.0-rc.1", {
				distTags: { latest: "27.1.0" },
			}),
		).toThrow("behind 27.1.0, the latest on npm");
	});

	test("a version bumped but not released is refused, unless given", () => {
		// dev today: 27.0.0-rc.1 in package.json, no tag, not on npm
		const today = { tags: ["v0.0.13"], distTags: { latest: "0.0.13" } };
		for (const channel of ["rc", "beta", "stable"]) {
			expect(() =>
				prepare(channel, "27.0.0-rc.1", { ...today, unreleased: true }),
			).toThrow(
				"27.0.0-rc.1 is bumped but not released yet; merge the release pull request first, or pass --version",
			);
		}
		expect(() =>
			prepare("patch", "27.0.1", {
				tags: ["v27.0.0"],
				distTags: { latest: "27.0.0" },
				branch: "release/27.0",
				unreleased: true,
			}),
		).toThrow("27.0.1 is bumped but not released yet");
		expect(
			version("rc", "27.0.0-rc.1", {
				...today,
				unreleased: true,
				explicit: "27.0.0-rc.2",
			}),
		).toBe("27.0.0-rc.2");
		// on npm without its tag (a release that failed halfway): released
		expect(
			version("rc", "27.0.0-rc.1", {
				tags: ["v0.0.13"],
				distTags: { latest: "0.0.13", rc: "27.0.0-rc.1" },
				unreleased: true,
			}),
		).toBe("27.0.0-rc.2");
		// the Next (alpha) and 0.0.<n> are never bumped by hand
		expect(version("beta", "27.1.0-alpha.3", { unreleased: true })).toBe(
			"27.1.0-beta.1",
		);
	});

	test("a version already tagged is refused", () => {
		expect(() =>
			prepare("rc", "27.0.0-rc.1", {
				tags: [...TAGS, "v27.0.0-rc.2"],
			}),
		).toThrow("v27.0.0-rc.2 is already released");
	});
});

describe("datedChangelog", () => {
	const ROOT = `# Changelog

## Unreleased

### Fixed

- A fix.

## 27.0.0-rc.1 — 2026-11-16

The first candidate.
`;
	const PACKAGE = `# Changelog

## 27.0.0-rc.1 — 2026-11-16

The first candidate.
`;

	test("dates the Unreleased section, entries kept", () => {
		expect(datedChangelog(ROOT, "27.0.0-rc.2", "2026-11-20")).toBe(
			ROOT.replace("## Unreleased", "## 27.0.0-rc.2 — 2026-11-20"),
		);
	});

	test("an Unreleased heading with more text, at the end of the file", () => {
		expect(
			datedChangelog(
				"# Changelog\n\n## unreleased (draft)\n\n- An entry.\n",
				"27.1.0",
				"2026-12-01",
			),
		).toBe("# Changelog\n\n## 27.1.0 — 2026-12-01\n\n- An entry.\n");
	});

	test("no Unreleased section: a prerelease is a candidate with no changes", () => {
		expect(datedChangelog(PACKAGE, "27.0.0-rc.2", "2026-11-20")).toBe(
			`# Changelog

## 27.0.0-rc.2 — 2026-11-20

A candidate of 27.0.0, with no changes since 27.0.0-rc.1.

## 27.0.0-rc.1 — 2026-11-16

The first candidate.
`,
		);
	});

	test("the note is added to the short section only", () => {
		const note = "See the [root CHANGELOG](../../CHANGELOG.md).";
		expect(datedChangelog(PACKAGE, "27.0.0", "2026-12-01", { note })).toContain(
			"## 27.0.0 — 2026-12-01\n\nThe stable release of 27.0.0-rc.1, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).\n\nSince the first release, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16); their sections below list the changes.\n\n## 27.0.0-rc.1",
		);
		expect(
			datedChangelog(ROOT, "27.0.0", "2026-12-01", { note }),
		).not.toContain(note);
	});

	test("an empty Unreleased section gets the short section", () => {
		const text =
			"# Changelog\n\n## Unreleased\n\n## 27.0.0 — 2026-12-01\n\nThe release.\n";
		expect(datedChangelog(text, "27.0.1", "2026-12-05")).toBe(
			"# Changelog\n\n## 27.0.1 — 2026-12-05\n\nNo changes since 27.0.0.\n\n## 27.0.0 — 2026-12-01\n\nThe release.\n",
		);
		expect(datedChangelog(text, "27.1.0-rc.1", "2026-12-05")).toContain(
			"A candidate of 27.1.0, with no changes since 27.0.0.",
		);
	});

	test("a changelog with no release yet", () => {
		expect(datedChangelog("# Changelog\n", "27.0.0-rc.1", "2026-11-16")).toBe(
			"# Changelog\n\n## 27.0.0-rc.1 — 2026-11-16\n\nA candidate of 27.0.0.\n",
		);
		expect(datedChangelog("# Changelog\n", "27.0.0", "2026-11-16")).toContain(
			"No changes of its own.",
		);
	});

	test("refuses a version that has a section, a bad date or version", () => {
		expect(() => datedChangelog(PACKAGE, "27.0.0-rc.1", "2026-11-20")).toThrow(
			"already has a section for 27.0.0-rc.1",
		);
		expect(() => datedChangelog(ROOT, "27.0.0-rc.2", "2026-13-01")).toThrow(
			"is not a date",
		);
		expect(() => datedChangelog(ROOT, "27.0.0-rc.2", "20/11/2026")).toThrow(
			"is not a date",
		);
		expect(() => datedChangelog(ROOT, "1.0.0", "2026-11-20")).toThrow(
			"not in the scheme",
		);
	});

	test("a stable after candidates links them since the previous stable", () => {
		const text = `# Changelog

## Unreleased

- A last fix.

## 27.0.0-rc.2 — 2026-11-20

- A fix.

## 27.0.0-rc.1 — 2026-11-16

- The candidate.

## 0.0.13 — 2026-11-16

- Old.
`;
		const since =
			"Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16) and [27.0.0-rc.2](#2700-rc2--2026-11-20); their sections below list the changes.";
		const dated = datedChangelog(text, "27.0.0", "2026-12-01");
		expect(dated).toContain(
			`## 27.0.0 — 2026-12-01\n\n${since}\n\n- A last fix.\n\n## 27.0.0-rc.2`,
		);
		expect(changelogSection(dated, "27.0.0")).toBe(`${since}\n\n- A last fix.`);
		expect(
			changelogSection(dated, "27.0.0", {
				linkBase: "https://github.com/o/r/blob/b/CHANGELOG.md",
			}),
		).toContain(
			"[27.0.0-rc.1](https://github.com/o/r/blob/b/CHANGELOG.md#2700-rc1--2026-11-16)",
		);
		// without entries: the short line, then the summary
		const empty = text.replace("- A last fix.\n\n", "");
		expect(datedChangelog(empty, "27.0.0", "2026-12-01")).toContain(
			`## 27.0.0 — 2026-12-01\n\nThe stable release of 27.0.0-rc.2, with no changes since.\n\n${since}\n\n## 27.0.0-rc.2`,
		);
		// a stable with no candidates, and a prerelease, get no summary
		expect(datedChangelog(text, "27.0.1", "2026-12-01")).not.toContain("Since");
		expect(datedChangelog(text, "27.0.0-rc.3", "2026-12-01")).not.toContain(
			"Since",
		);
	});

	test("changelogSection gives the body of a section", () => {
		const dated = datedChangelog(ROOT, "27.0.0-rc.2", "2026-11-20");
		expect(changelogSection(dated, "27.0.0-rc.2")).toBe(
			"### Fixed\n\n- A fix.",
		);
		expect(changelogSection(dated, "27.0.0-rc.1")).toBe("The first candidate.");
		expect(() => changelogSection(dated, "27.0.0")).toThrow(
			"no section for 27.0.0",
		);
	});
});

describe("pinWorkspaceRanges", () => {
	const repo = join(import.meta.dir, "..");
	/** The folders of packages/, which also holds files (`maturity.json`). */
	const packagesOf = (root: string) =>
		readdirSync(join(root, "packages"), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	/** A copy of the manifests of the repository, as a pack would see them. */
	const copy = () => {
		const root = mkdtempSync(join(tmpdir(), "afora-pin-"));
		copyFileSync(join(repo, "package.json"), join(root, "package.json"));
		for (const dir of packagesOf(repo)) {
			mkdirSync(join(root, "packages", dir), { recursive: true });
			copyFileSync(
				join(repo, "packages", dir, "package.json"),
				join(root, "packages", dir, "package.json"),
			);
		}
		return root;
	};

	test("pins every workspace: range and every @afora peer but the core, exact for a prerelease (#319)", () => {
		expect(pinOf("27.1.0-beta.3")).toBe("27.1.0-beta.3");
		expect(pinOf("27.1.0")).toBe("^27.1.0");
		const root = copy();
		const written = pinWorkspaceRanges("27.1.0-beta.3", root);
		expect(written.length).toBeGreaterThan(0);
		for (const dir of packagesOf(root)) {
			const text = readFileSync(
				join(root, "packages", dir, "package.json"),
				"utf8",
			);
			expect({ dir, workspace: text.includes("workspace:") }).toEqual({
				dir,
				workspace: false,
			});
		}
		const cli = JSON.parse(
			readFileSync(join(root, "packages/cli/package.json"), "utf8"),
		);
		expect(cli.dependencies["@afora/codegen"]).toBe("27.1.0-beta.3");
		expect(cli.peerDependencies["@afora/mcp"]).toBe("27.1.0-beta.3");
		// The core peer is the range of setVersion, not a pin.
		expect(cli.peerDependencies["@afora/core"]).not.toBe("27.1.0-beta.3");
		expect(pinWorkspaceRanges("27.1.0-beta.3", root)).toEqual([]);
	});

	test("npm pack of @afora/cli, after the pin, has no workspace: range (#319)", async () => {
		const root = copy();
		pinWorkspaceRanges("27.1.0-beta.3", root);
		const dir = join(root, "packages/cli");
		const out = mkdtempSync(join(tmpdir(), "afora-pack-"));
		const pack = Bun.spawnSync(
			["npm", "pack", "--ignore-scripts", "--pack-destination", out],
			{ cwd: dir, stdout: "pipe", stderr: "pipe" },
		);
		expect(pack.exitCode).toBe(0);
		const tarball = pack.stdout.toString().trim().split("\n").at(-1) as string;
		const manifest = Bun.spawnSync(
			["tar", "-xzOf", join(out, tarball), "package/package.json"],
			{ stdout: "pipe" },
		).stdout.toString();
		expect(JSON.parse(manifest).name).toBe("@afora/cli");
		expect(manifest).not.toContain("workspace:");
	});
});
