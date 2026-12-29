/**
 * Reads `packages/maturity.json`, the level of every package, entry and part
 * of `afora.json`, and checks it against the repository: every export has a
 * level, and whatever moved up has the evidence of the bar of VERSIONING.md.
 * That the branch rules require the job of a kit is not seen from here.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const LEVELS = ["experimental", "stable", "proven"] as const;
export type Level = (typeof LEVELS)[number];

interface Bar {
	readonly kit: { readonly job: string; readonly test: string };
	readonly release: string;
	readonly stores: string | { readonly test: string };
	readonly docs: string;
	readonly usedBy?: { readonly reference: string; readonly outside: string };
}

export interface Entry {
	readonly level: Level;
	/** The issue of the next promotion. */
	readonly next: number | null;
	/** What that promotion still waits for. Nothing is generated from it. */
	readonly missing?: string;
	/**
	 * Levels of catalog names that differ from the one of the entry. One above
	 * experimental needs the bar of this entry, or a sibling entry with a bar
	 * that states the same name at the same level and whose source exports
	 * what the catalog of the package names for it.
	 */
	readonly catalog?: Readonly<Record<string, Level>>;
	/** The version that moved it up. */
	readonly promoted?: string;
	readonly bar?: Bar;
	readonly marked?: {
		readonly date: string;
		readonly reason: "owner" | "bar";
		readonly issue: number;
	};
}

export interface Part extends Entry {
	/** What of an `afora.json` it is. */
	readonly covers?: readonly string[];
}

export interface Maturity {
	packages: Record<string, { owner: string; entries: Record<string, Entry> }>;
	parts: Record<string, Part>;
}

/**
 * What was stable when the bar was written (#695): it carries no record of a
 * move. Closed: whatever else is stable or proven needs `promoted` and `bar`.
 */
const STABLE_BEFORE: ReadonlySet<string> = new Set([
	"@afora/core",
	"@afora/core/client",
	"@afora/core/adapters",
	"@afora/core/testing",
	"@afora/cli",
	"@afora/cli/ui",
	"@afora/codegen",
	"@afora/codegen/cli",
	"create-afora",
	"@afora/drizzle",
	"@afora/dynamodb",
	"@afora/elysia",
	"@afora/express",
	"@afora/fastify",
	"@afora/hono",
	"@afora/mail",
	"@afora/mail/testing",
	"@afora/mcp",
	"@afora/mcp/cli",
	"@afora/mvc",
	"@afora/otel",
	"@afora/payments",
	"@afora/payments/testing",
	"@afora/storage",
	"@afora/storage/testing",
	"@afora/ws",
]);

export const readMaturity = (root: string): Maturity =>
	JSON.parse(readFileSync(join(root, "packages/maturity.json"), "utf8"));

/** Exports that are data, not an entry of the package. */
const NOT_ENTRIES = new Set(["./package.json", "./afora.schema.json"]);

export const specifierOf = (name: string, entry: string): string =>
	entry === "." ? name : `${name}${entry.slice(1)}`;

/** The entries and the folder of each package of the repository, by name. */
function packagesOf(
	root: string,
): Map<string, { entries: string[]; dir: string }> {
	const folders = readdirSync(join(root, "packages"), { withFileTypes: true })
		.filter((found) => found.isDirectory())
		.map((found) => `packages/${found.name}/package.json`)
		.filter((file) => existsSync(join(root, file)));
	return new Map(
		["package.json", ...folders].map((file) => {
			const { name, exports } = JSON.parse(
				readFileSync(join(root, file), "utf8"),
			);
			const entries = Object.keys(exports ?? {}).filter(
				(entry) => !NOT_ENTRIES.has(entry),
			);
			// A package with no code export, such as a `bin`, is one entry.
			return [
				name as string,
				{
					entries: entries.length > 0 ? entries : ["."],
					dir: join(file, ".."),
				},
			];
		}),
	);
}

interface Step {
	readonly run?: string;
	readonly "continue-on-error"?: unknown;
}
interface Job {
	readonly steps?: readonly Step[];
	readonly "continue-on-error"?: unknown;
}

/**
 * The catalog names of the package at `dir` whose export the module of
 * `entry` (`src/<entry>.ts`) exports: what the bar of that entry can speak for.
 */
function namesOf(root: string, dir: string, entry: string): Set<string> {
	const source = join(root, dir, `src/${entry === "." ? "index" : entry}.ts`);
	if (!existsSync(source)) return new Set();
	const { exports } = new Bun.Transpiler({ loader: "ts" }).scan(
		readFileSync(source, "utf8"),
	);
	const manifest = JSON.parse(
		readFileSync(join(root, dir, "package.json"), "utf8"),
	);
	const listed = Object.values(manifest.afora ?? {}).flat() as {
		name: string;
		export?: string;
	}[];
	return new Set(
		listed
			.filter((each) => each.export && exports.includes(each.export))
			.map((each) => each.name),
	);
}

/** Whether a command names `test`, whole or as `--cwd <dir> <rest>`. */
function names(run: string, test: string): boolean {
	return run.split("\n").some((line) => {
		const words = line.trim().split(/\s+/);
		const cwd = words[words.indexOf("--cwd") + 1];
		return words.some(
			(word) =>
				word === test || (words.includes("--cwd") && `${cwd}/${word}` === test),
		);
	});
}

function kitProblem(root: string, { job, test }: Bar["kit"]): string[] {
	const { jobs } = Bun.YAML.parse(
		readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
	) as { jobs: Record<string, Job | undefined> };
	const found = jobs[job];
	if (!found) return [`ci.yml has no job "${job}"`];
	const problems: string[] = [];
	const steps = (found.steps ?? []).filter((step) =>
		names(step.run ?? "", test),
	);
	if (steps.length === 0) problems.push(`no run of "${job}" names ${test}`);
	const soft = [found, ...steps].some(
		(one) => (one["continue-on-error"] ?? false) !== false,
	);
	if (soft) problems.push(`"${job}" has continue-on-error: it is not required`);
	if (!existsSync(join(root, test))) problems.push(`${test} is not a file`);
	return problems;
}

/** The anchor GitHub gives a heading, as scripts/check-doc-links.ts. */
const slugOf = (heading: string): string =>
	heading
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.trim()
		.replace(/\s/g, "-");

function docsProblem(root: string, docs: string): string[] {
	const [file = "", anchor] = docs.split("#");
	if (!existsSync(join(root, file))) return [`${file} is not a file`];
	const anchors = readFileSync(join(root, file), "utf8")
		.split("\n")
		.flatMap((line) => /^#{1,6}\s+(.*)$/.exec(line)?.[1] ?? [])
		.map((heading) => slugOf(heading.replace(/`/g, "")));
	if (anchor && anchors.includes(anchor)) return [];
	return [`${docs}: name the section of the limits, #${anchor ?? ""} is none`];
}

/**
 * The release must be published, and nothing newer in the CHANGELOG may name
 * the specifier in a line of a breaking change. A heuristic: the reviewer
 * reads the diff too.
 */
function releaseProblem(
	root: string,
	release: string,
	specifier: string,
): string[] {
	if (release.includes("alpha")) {
		return [`${release} is an alpha: it does not count as a release`];
	}
	const lines = readFileSync(join(root, "CHANGELOG.md"), "utf8").split("\n");
	const at = lines.findIndex(
		(line) =>
			line.startsWith(`## ${release} — `) && / — \d{4}-\d{2}-\d{2}$/.test(line),
	);
	if (at < 0) return [`CHANGELOG.md has no dated "## ${release}"`];
	const broke = lines
		.slice(0, at)
		.some(
			(line) =>
				line.includes("**Breaking.**") && line.includes(`\`${specifier}\``),
		);
	return broke ? [`a **Breaking.** change came after ${release}`] : [];
}

function barProblems(root: string, specifier: string, bar: Bar): string[] {
	const { kit, release, stores, docs } = bar;
	const stored =
		typeof stores === "object"
			? existsSync(join(root, stores.test))
				? []
				: [`${stores.test} is not a file`]
			: /^none: \S/.test(stores ?? "")
				? []
				: ['stores is { "test" } or "none: <why>"'];
	return [
		...(kit ? kitProblem(root, kit) : ["the bar has no kit"]),
		...(release
			? releaseProblem(root, release, specifier)
			: ["the bar has no release"]),
		...stored,
		...(docs ? docsProblem(root, docs) : ["the bar has no docs"]),
	];
}

function markProblems(mark: NonNullable<Entry["marked"]>): string[] {
	const problems: string[] = [];
	if (!/^\d{4}-\d{2}-\d{2}$/.test(mark.date ?? "")) {
		problems.push("marked.date is YYYY-MM-DD");
	}
	if (mark.reason !== "owner" && mark.reason !== "bar") {
		problems.push('marked.reason is "owner" or "bar"');
	}
	if (!Number.isInteger(mark.issue)) problems.push("marked.issue is a number");
	return problems;
}

function entryProblems(
	root: string,
	specifier: string,
	entry: Entry,
	before: ReadonlySet<string>,
	covered: ReadonlyMap<string, readonly Level[]> = new Map(),
): string[] {
	const problems: string[] = [];
	const levels = [entry.level, ...Object.values(entry.catalog ?? {})];
	if (levels.some((level) => !LEVELS.includes(level))) {
		problems.push(`a level is one of ${LEVELS.join(", ")}`);
	}
	if (entry.next !== null && !Number.isInteger(entry.next)) {
		problems.push("next is the number of an issue, or null");
	}
	const moved = entry.promoted !== undefined || entry.bar !== undefined;
	// A catalog name an entry only exports again moved with the sibling that has
	// its bar, which is checked as its own entry.
	const moves = Object.entries(entry.catalog ?? {}).filter(
		([name, level]) => !covered.get(name)?.includes(level),
	);
	const above = [entry.level, ...moves.map(([, level]) => level)].some(
		(level) => level !== "experimental",
	);
	if (!moved && above && !before.has(specifier)) {
		problems.push("a level above experimental needs its bar");
	}
	if (moved) {
		if (!entry.promoted) problems.push("a bar needs `promoted`");
		if (entry.bar) {
			problems.push(...barProblems(root, specifier, entry.bar));
		} else problems.push("a promotion needs its bar");
	}
	if (entry.level === "proven") {
		const { reference, outside } = entry.bar?.usedBy ?? {};
		if (!reference || !existsSync(join(root, reference)) || !outside) {
			problems.push("proven needs bar.usedBy, a reference and an outside one");
		}
	}
	if (entry.marked) problems.push(...markProblems(entry.marked));
	return problems.map((problem) => `${specifier}: ${problem}`);
}

/** What is wrong with `data` in the repository at `root`; empty is good. */
export function checkMaturity(
	root: string,
	data: Maturity,
	before = STABLE_BEFORE,
): string[] {
	const problems: string[] = [];
	const found = packagesOf(root);
	const owners = readFileSync(join(root, ".github/CODEOWNERS"), "utf8")
		.split("\n")
		.filter((line) => !line.startsWith("#"))
		.flatMap((line) => line.split(/\s+/));
	for (const name of Object.keys(data.packages)) {
		if (!found.has(name)) problems.push(`${name}: no such package`);
	}
	for (const [name, { entries: exported, dir }] of found) {
		const stated = data.packages[name];
		if (!stated) {
			problems.push(`${name}: the package has no level`);
			continue;
		}
		if (!owners.includes(`@${stated.owner}`)) {
			problems.push(`${name}: @${stated.owner} is not in CODEOWNERS`);
		}
		for (const entry of exported) {
			if (!stated.entries[entry]) {
				problems.push(`${name}: the export "${entry}" has no entry`);
			}
		}
		for (const [entry, value] of Object.entries(stated.entries)) {
			if (!exported.includes(entry)) {
				problems.push(`${name}: "${entry}" is not an export`);
			}
			const specifier = specifierOf(name, entry);
			const covered = new Map<string, Level[]>();
			for (const [other, sibling] of Object.entries(stated.entries)) {
				if (other === entry || sibling.bar === undefined) continue;
				const exported = namesOf(root, dir, other.replace(/^\.\//, ""));
				for (const [id, level] of Object.entries(sibling.catalog ?? {})) {
					if (!exported.has(id)) continue;
					covered.set(id, [...(covered.get(id) ?? []), level]);
				}
			}
			problems.push(...entryProblems(root, specifier, value, before, covered));
		}
	}
	for (const [id, part] of Object.entries(data.parts)) {
		problems.push(...entryProblems(root, id, part, before));
	}
	return problems;
}
