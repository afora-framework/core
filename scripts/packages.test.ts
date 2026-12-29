import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

// .github/workflows/adapters-live.yml runs only from main, so what a pull
// request can prove of it is its shape and its gate script.
interface LiveStep {
	readonly run?: string;
	readonly env?: Record<string, string>;
}
interface LiveJob {
	readonly if?: string;
	readonly needs?: string;
	readonly environment?: string;
	readonly permissions?: Record<string, string>;
	readonly "continue-on-error"?: unknown;
	readonly steps: LiveStep[];
}
interface LiveWorkflow {
	readonly on: unknown;
	readonly permissions?: Record<string, string>;
	readonly env?: Record<string, string>;
	readonly jobs: Record<string, LiveJob>;
}

const live = () => read(".github/workflows/adapters-live.yml");
const workflowOf = (source: string) => Bun.YAML.parse(source) as LiveWorkflow;

/** What would let a pull request or a writing token reach the live workflow. */
function triggerProblems(source: string): string[] {
	const { on, permissions, jobs } = workflowOf(source);
	const problems: string[] = [];
	const triggers =
		typeof on === "string" ? [on] : Object.keys(on as object).sort();
	if (triggers.join() !== "schedule,workflow_dispatch") {
		problems.push(`triggers: ${triggers.join()}`);
	}
	const readOnly = JSON.stringify({ contents: "read" });
	if (JSON.stringify(permissions) !== readOnly) problems.push("permissions");
	for (const [name, job] of Object.entries(jobs)) {
		if (job.permissions && JSON.stringify(job.permissions) !== readOnly) {
			problems.push(`${name}: permissions`);
		}
		if (!job.if?.includes("github.repository == 'afora-framework/core'")) {
			problems.push(`${name}: runs in a fork`);
		}
		if (job["continue-on-error"] !== undefined) {
			problems.push(`${name}: continue-on-error`);
		}
	}
	return problems;
}

/** Where a secret's value is read outside the step that runs a kit. */
function secretProblems(source: string): string[] {
	const workflow = workflowOf(source);
	const problems: string[] = [];
	const walk = (value: unknown, path: string, kit: boolean): void => {
		if (typeof value === "string") {
			const rest = value.replace(/secrets\.\w+ != ''/g, "");
			if (/\bsecrets\b/.test(rest) && !kit) problems.push(path);
		} else if (typeof value === "object" && value !== null) {
			for (const [key, each] of Object.entries(value)) {
				walk(each, `${path}.${key}`, kit);
			}
		}
	};
	const { jobs, ...top } = workflow;
	walk(top, "workflow", false);
	for (const [name, job] of Object.entries(jobs)) {
		const { steps, ...rest } = job;
		walk(rest, name, false);
		for (const [index, step] of steps.entries()) {
			const { env, ...others } = step;
			walk(others, `${name}.${index}`, false);
			walk(env, `${name}.${index}.env`, /^bun test /.test(step.run ?? ""));
		}
		if (
			JSON.stringify(job).includes("secrets.") &&
			job.environment !== "live"
		) {
			problems.push(`${name}: not in the environment live`);
		}
	}
	return problems;
}

test("the live workflow has no pull_request trigger and no write (#671)", () => {
	expect(triggerProblems(live())).toEqual([]);
	expect(
		triggerProblems(live().replace("on:\n", "on:\n  pull_request:\n")),
	).not.toEqual([]);
	expect(
		triggerProblems(live().replace("contents: read", "contents: write")),
	).not.toEqual([]);
});

test("secrets are only in the step that runs a kit (#671)", () => {
	expect(secretProblems(live())).toEqual([]);
	const leaked = live().replace(
		"permissions:\n",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: an expression of Actions, not a template
		"env:\n  KEY: ${{ secrets.STRIPE_SECRET_KEY }}\n\n$&",
	);
	expect(secretProblems(leaked)).toEqual(["workflow.env.KEY"]);
});

/** Runs scripts/live-gate.sh with `set` as the secrets that are set. */
function gate(mode: "report" | "pix", set: readonly string[]) {
	const folder = mkdtempSync(join(tmpdir(), "afora-live-gate-"));
	try {
		const output = join(folder, "output");
		const summary = join(folder, "summary");
		const run = Bun.spawnSync(["bash", "scripts/live-gate.sh", mode], {
			cwd: root,
			env: {
				PATH: process.env.PATH ?? "",
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: summary,
				...Object.fromEntries(set.map((name) => [`HAS_${name}`, "true"])),
			},
		});
		const written = (file: string) => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return "";
			}
		};
		return {
			code: run.exitCode,
			log: run.stdout.toString(),
			output: written(output),
			summary: written(summary),
		};
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

const PIX = [
	"PIX_BASE_URL",
	"PIX_CLIENT_ID",
	"PIX_CLIENT_SECRET",
	"PIX_KEY",
	"PIX_CERT",
	"PIX_CERT_KEY",
];

test("a missing secret skips and a half set fails (#671)", () => {
	const none = gate("report", []);
	expect(none.code).toBe(0);
	expect(none.output).toBe("stripe=false\npix=false\n");
	expect(none.summary).toContain(
		"Stripe: not run, STRIPE_SECRET_KEY is not set",
	);
	expect(gate("report", ["STRIPE_SECRET_KEY"]).output).toBe(
		"stripe=true\npix=false\n",
	);

	// A half set does not fail the gate, which would skip Stripe with it: it
	// fails in the Pix job.
	const half = gate("report", ["STRIPE_SECRET_KEY", "PIX_KEY"]);
	expect(half.code).toBe(0);
	expect(half.output).toBe("stripe=true\npix=true\n");
	const refused = gate("pix", ["PIX_KEY"]);
	expect(refused.code).toBe(1);
	expect(refused.log).toContain("PIX_BASE_URL");
	expect(refused.log).not.toContain(" PIX_KEY");
	expect(gate("pix", PIX).code).toBe(0);
	expect(gate("report", PIX).output).toBe("stripe=false\npix=true\n");

	const { jobs } = workflowOf(live());
	for (const service of ["stripe", "pix"]) {
		const job = jobs[`live-${service}`];
		expect(job?.needs).toBe("gate");
		expect(job?.if).toContain(`needs.gate.outputs.${service} == 'true'`);
	}
	expect(jobs.gate?.steps.map((step) => step.run)).toContain(
		"bash scripts/live-gate.sh report",
	);
	expect(jobs["live-pix"]?.steps.map((step) => step.run)).toContain(
		"bash scripts/live-gate.sh pix",
	);
});

test("the live Stripe job fails on a key it would skip (#671)", () => {
	// No `sk_test_` key here: with one the kit would call Stripe.
	for (const key of ["", "rk_test_not_a_key"]) {
		const run = Bun.spawnSync(
			[
				process.execPath,
				"test",
				"--cwd",
				"packages/payments",
				"tests/stripe-live.test.ts",
			],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH ?? "",
					GITHUB_JOB: "live-stripe",
					STRIPE_SECRET_KEY: key,
				},
			},
		);
		expect(run.stderr.toString()).toContain("(fail) the live job runs the kit");
		expect(run.exitCode).not.toBe(0);
	}
}, 60_000);
