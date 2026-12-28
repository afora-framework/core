import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const ENTRIES: Record<string, string> = {
	"@afora/core": "src/index.ts",
	"@afora/core/client": "src/client.ts",
	"@afora/core/adapters": "src/adapters.ts",
	"@afora/core/experimental": "src/experimental.ts",
	"@afora/core/steps": "src/steps.ts",
	"@afora/core/testing": "src/testing/index.ts",
	"@afora/rag/testing": "packages/rag/src/testing.ts",
};
const KINDS = [
	"afora-provider",
	"afora-sink",
	"afora-stage",
	"afora-plugin",
	"afora-service",
	"afora-formula",
	"afora-tool",
];

test("every package under packages/ carries `afora` and one kind keyword", () => {
	const dirs = readdirSync(join(root, "packages"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter(
			(name) => Bun.file(join(root, "packages", name, "package.json")).size > 0,
		);
	expect(dirs.length).toBeGreaterThan(0);
	for (const dir of dirs) {
		const keywords: string[] =
			JSON.parse(read(`packages/${dir}/package.json`)).keywords ?? [];
		expect(keywords, dir).toContain("afora");
		expect(
			keywords.filter((word) => KINDS.includes(word)).length,
			`${dir} needs exactly one of ${KINDS.join(", ")}`,
		).toBe(1);
	}
});

test("the package.json of VERSIONING.md follows its own policy", () => {
	const section =
		read("VERSIONING.md").split("## Packages built on afora")[1] ?? "";
	const json = /```json\n([\s\S]*?)```/.exec(section)?.[1];
	const pkg = JSON.parse(json ?? "null");
	expect(pkg.name).toMatch(
		/^(afora-[a-z]+-[a-z0-9-]+|@[a-z0-9-]+\/afora-[a-z0-9-]+)$/,
	);
	expect(Object.keys(pkg.peerDependencies).sort()).toEqual([
		"@afora/core",
		"typebox",
	]);
	expect(pkg.dependencies?.["@afora/core"]).toBeUndefined();
	expect(pkg.dependencies?.typebox).toBeUndefined();
	const range: string = pkg.peerDependencies["@afora/core"];
	expect(range).toMatch(/^\^27\.\d+\.\d+$/);
	expect(Bun.semver.satisfies("27.9.3", range)).toBe(true);
	expect(Bun.semver.satisfies("28.0.0", range)).toBe(false);
	expect(Bun.semver.satisfies("27.1.0-beta.3", range)).toBe(false);
	// the range of a package that needs a prerelease, as the text gives it
	const prerelease =
		/`(>=27\.\d+\.\d+-beta\.\d+ <28)`/.exec(section)?.[1] ?? "";
	expect(prerelease).not.toBe("");
	const from = /^>=(\S+)/.exec(prerelease)?.[1] ?? "";
	expect(Bun.semver.satisfies(from, prerelease)).toBe(true);
	expect(Bun.semver.satisfies("27.1.0", prerelease)).toBe(true);
	expect(Bun.semver.satisfies("27.4.2", prerelease)).toBe(true);
	expect(Bun.semver.satisfies("27.1.0-beta.2", prerelease)).toBe(false);
	expect(Bun.semver.satisfies("27.2.0-beta.1", prerelease)).toBe(false);
	expect(Bun.semver.satisfies("28.0.0", prerelease)).toBe(false);
	expect(pkg.keywords).toContain("afora");
	expect(
		pkg.keywords.filter((word: string) => KINDS.includes(word)),
	).toHaveLength(1);
	for (const entry of pkg.afora.providers) {
		expect(typeof entry.name).toBe("string");
		expect(typeof entry.export).toBe("string");
	}
});

test("VERSIONING.md names every export of @afora/core/testing", () => {
	const source = read("src/testing/index.ts");
	const names = [...source.matchAll(/export (?:type )?\{([^}]*)\}/g)]
		.flatMap((match) => (match[1] ?? "").split(","))
		.map((name) => name.trim())
		.filter(Boolean);
	expect(names.length).toBeGreaterThan(20);
	const versioning =
		read("VERSIONING.md")
			.split("## What is the contract")[1]
			?.split("\n## ")[0] ?? "";
	expect(versioning.length).toBeGreaterThan(500);
	for (const name of names) expect(versioning, name).toContain(`\`${name}\``);
});

/** The names an entry exports, values and types, read from its source files. */
async function exportedBy(entry: string): Promise<Set<string>> {
	const module = (await import(join(root, ENTRIES[entry] as string))) as object;
	return new Set(Object.keys(module));
}

test("every builder and kit of docs/writing-a-package.md is exported from the entry it says", async () => {
	const table = read("docs/writing-a-package.md")
		.split("## The kinds")[1]
		?.split("\n")
		.filter(
			(line) =>
				line.startsWith("| ") &&
				!line.startsWith("| ---") &&
				!line.startsWith("| Kind"),
		);
	expect(table?.length).toBeGreaterThanOrEqual(9);
	const exports = new Map<string, Set<string>>();
	for (const entry of Object.keys(ENTRIES))
		exports.set(entry, await exportedBy(entry));
	const ticks = (cell: string) =>
		[...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
	for (const row of table ?? []) {
		const cells = row
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim());
		const [kind, , builders = "", imports = "", kit = ""] = cells;
		const entries = ticks(imports).filter((name) => name in ENTRIES);
		for (const name of ticks(builders)) {
			const from = new RegExp(`\`${name}\` from \`(@afora/[^\`]+)\``).exec(
				imports,
			)?.[1];
			const where = from ? [from] : entries;
			expect(
				where.some((entry) => exports.get(entry)?.has(name)),
				`${kind}: ${name} is not exported from ${where.join(" or ")}`,
			).toBe(true);
		}
		// the kit of the core, unless the row names the testing entry of a package
		const testing =
			entries.find((entry) => entry.endsWith("/testing")) ??
			"@afora/core/testing";
		for (const name of ticks(kit)) {
			expect(
				exports.get(testing)?.has(name),
				`${kind}: ${name} is not exported from ${testing}`,
			).toBe(true);
		}
	}
});
