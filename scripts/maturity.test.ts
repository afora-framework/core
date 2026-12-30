import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	MATURITY_ENTRIES,
	MATURITY_PARTS,
} from "../packages/codegen/src/maturity-data";
import { staleViews, viewsOf } from "./gen-maturity";
import {
	checkMaturity,
	type Entry,
	type Maturity,
	readMaturity,
} from "./maturity";

const root = join(import.meta.dir, "..");
const made: string[] = [];
afterAll(() => {
	for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

const CI = `jobs:
  kit:
    steps:
      - run: bun test packages/demo/tests/kit.test.ts
  relative:
    steps:
      - run: bun test --cwd packages/demo tests/kit.test.ts
  informative:
    continue-on-error: true
    steps:
      - run: bun test packages/demo/tests/kit.test.ts
  soft:
    steps:
      - run: bun test packages/demo/tests/kit.test.ts
        continue-on-error: true
`;

const CHANGELOG = `# Changelog

## Unreleased

- **Breaking.** \`@afora/demo/other\` lost an option.

## 27.2.0-beta.2 — unreleased

## 27.2.0-beta.1 — 2026-12-19

## 27.2.0-alpha.1 — 2026-12-10

## 27.1.0 — 2026-12-01

- **Breaking.** \`@afora/demo\` changed before this release.
`;

/** A repository of the core and one package, `@afora/demo`. */
function fixture(changelog = CHANGELOG): string {
	const folder = mkdtempSync(join(tmpdir(), "afora-maturity-"));
	made.push(folder);
	const files: Record<string, string> = {
		"package.json": JSON.stringify({
			name: "@afora/core",
			exports: { ".": "./index.js", "./package.json": "./package.json" },
		}),
		"packages/demo/package.json": JSON.stringify({
			name: "@afora/demo",
			exports: { ".": "./index.js", "./package.json": "./package.json" },
		}),
		"packages/demo/tests/kit.test.ts": "",
		"docs/demo.md": "# Demo\n\n## Limits\n",
		".github/CODEOWNERS": "/packages/ @someone\n",
		".github/workflows/ci.yml": CI,
		"CHANGELOG.md": changelog,
	};
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), content);
	}
	return folder;
}

const PROMOTED: Entry = {
	level: "stable",
	next: null,
	promoted: "27.2.0-beta.8",
	bar: {
		kit: { job: "kit", test: "packages/demo/tests/kit.test.ts" },
		release: "27.2.0-beta.1",
		stores: "none: it stores nothing",
		docs: "docs/demo.md#limits",
	},
};

const dataOf = (entry: Entry, owner = "someone"): Maturity => ({
	packages: {
		"@afora/core": {
			owner: "someone",
			entries: { ".": { level: "stable", next: null } },
		},
		"@afora/demo": { owner, entries: { ".": entry } },
	},
	parts: {},
});

const problemsOf = (entry: Entry, folder = fixture()) =>
	checkMaturity(folder, dataOf(entry)).join("\n");

const barWith = (bar: Partial<NonNullable<Entry["bar"]>>): Entry => ({
	...PROMOTED,
	bar: { ...(PROMOTED.bar as NonNullable<Entry["bar"]>), ...bar },
});

test("every package and entry has a level (#695)", () => {
	const data = readMaturity(root);
	expect(checkMaturity(root, data)).toEqual([]);

	const folder = fixture();
	const short = dataOf(PROMOTED);
	delete short.packages["@afora/demo"];
	expect(checkMaturity(folder, short).join("\n")).toContain("@afora/demo");
	const extra = dataOf(PROMOTED);
	(extra.packages["@afora/demo"] as { entries: object }).entries = {
		"./gone": { level: "stable", next: null },
	};
	const problems = checkMaturity(folder, extra).join("\n");
	expect(problems).toContain('@afora/demo: the export "." has no entry');
	expect(problems).toContain('@afora/demo: "./gone" is not an export');
	expect(problemsOf({ level: "beta" as Entry["level"], next: null })).toContain(
		"level",
	);
});

test("a level goes up only with its bar (#695)", () => {
	const data = readMaturity(root);
	const entry = data.packages["@afora/storage"]?.entries["./std"] as Entry;
	(
		data.packages["@afora/storage"] as { entries: Record<string, Entry> }
	).entries["./std"] = { ...entry, level: "stable" };
	(data.parts.jobs as { level: string }).level = "stable";
	const problems = checkMaturity(root, data).join("\n");
	expect(problems).toContain("@afora/storage/std: a level above experimental");
	expect(problems).toContain("jobs: a level above experimental");

	// a new entry, or a catalog name of an experimental one, is no different
	expect(problemsOf({ level: "stable", next: null })).toContain(
		"needs its bar",
	);
	expect(
		problemsOf({
			level: "experimental",
			next: null,
			catalog: { thing: "stable" },
		}),
	).toContain("needs its bar");
	expect(problemsOf({ level: "experimental", next: null })).toBe("");
});

test("no entry is proven without usedBy (#695)", () => {
	const data = readMaturity(root);
	const all = [
		...Object.values(data.packages).flatMap(({ entries }) =>
			Object.values(entries),
		),
		...Object.values(data.parts),
	];
	expect(all.filter(({ level }) => level === "proven")).toEqual([]);

	expect(problemsOf({ level: "proven", next: null })).toContain("usedBy");
	expect(problemsOf({ ...PROMOTED, level: "proven" })).toContain("usedBy");
});

test("a promotion without its evidence is refused (#695)", () => {
	expect(problemsOf(PROMOTED)).toBe("");
	expect(
		problemsOf(
			barWith({
				kit: { job: "relative", test: "packages/demo/tests/kit.test.ts" },
			}),
		),
	).toBe("");

	const kit = (job: string, path = "packages/demo/tests/kit.test.ts") =>
		problemsOf(barWith({ kit: { job, test: path } }));
	expect(kit("absent")).toContain('no job "absent"');
	expect(kit("informative")).toContain("continue-on-error");
	expect(kit("soft")).toContain("continue-on-error");
	expect(kit("kit", "packages/demo/tests/other.test.ts")).toContain(
		"no run of",
	);

	expect(problemsOf(barWith({ release: "27.2.0-beta.2" }))).toContain(
		"27.2.0-beta.2",
	);
	expect(problemsOf(barWith({ release: "27.2.0-alpha.1" }))).toContain("alpha");
	const broken = CHANGELOG.replace("demo/other`", "demo`");
	expect(problemsOf(PROMOTED, fixture(broken))).toContain("Breaking");

	expect(
		checkMaturity(fixture(), dataOf(PROMOTED, "nobody")).join("\n"),
	).toContain("@nobody");
	expect(
		problemsOf(barWith({ stores: { test: "packages/demo/tests/gone.ts" } })),
	).toContain("gone.ts");
	expect(problemsOf(barWith({ stores: "nothing" }))).toContain("stores");
	expect(problemsOf(barWith({ docs: "docs/gone.md#limits" }))).toContain(
		"gone.md",
	);
	expect(problemsOf(barWith({ docs: "docs/demo.md#gone" }))).toContain("#gone");
	expect(problemsOf({ ...PROMOTED, bar: undefined })).toContain("bar");
});

test("a mark says when, why and in which issue (#695)", () => {
	const marked = (mark: object) =>
		checkMaturity(
			fixture(),
			dataOf({
				level: "stable",
				next: null,
				marked: mark as NonNullable<Entry["marked"]>,
			}),
			new Set(["@afora/core", "@afora/demo"]),
		).join("\n");
	expect(marked({ date: "2027-01-02", reason: "owner", issue: 701 })).toBe("");
	expect(marked({ date: "soon", reason: "owner", issue: 701 })).toContain(
		"date",
	);
	expect(marked({ date: "2027-01-02", reason: "old", issue: 701 })).toContain(
		"reason",
	);
	expect(marked({ date: "2027-01-02", reason: "bar" })).toContain("issue");
});

test("the READMEs and the codegen data are what maturity.json gives (#695)", () => {
	const data = readMaturity(root);
	expect(staleViews(root, data)).toEqual([]);

	const read = (path: string) => readFileSync(join(root, path), "utf8");
	expect(read("packages/storage/README.md")).toContain(
		"![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)",
	);
	expect(read("packages/storage/README.md")).toContain(
		"Entries: `./std`, `./images`, `./images/sharp` experimental.",
	);
	expect(read("packages/store/README.md")).toContain(
		"afora-experimental-E4572E",
	);
	expect(MATURITY_ENTRIES["@afora/mail/smtp"]).toEqual({
		level: "stable",
		next: null,
	});
	expect(MATURITY_PARTS.jobs).toEqual({ level: "experimental", next: 670 });
});

test("a changed level makes --check fail (#695)", () => {
	const data = readMaturity(root);
	const entry = data.packages["@afora/store"]?.entries["."] as Entry;
	(data.packages["@afora/store"] as { entries: Record<string, Entry> }).entries[
		"."
	] = {
		...entry,
		level: "stable",
		marked: { date: "2027-01-02", reason: "owner", issue: 701 },
	};
	expect(staleViews(root, data).sort()).toEqual([
		"README.md",
		"packages/codegen/src/maturity-data.ts",
		"packages/store/README.md",
	]);
	expect(viewsOf(root, data).get("packages/store/README.md")).toContain(
		"afora-stable%20·%20marked%202027--01--02-4E7C5B",
	);
});

interface CiStep {
	readonly uses?: string;
	readonly run?: string;
	readonly with?: Record<string, unknown>;
	readonly "continue-on-error"?: unknown;
}
interface CiJob {
	readonly name: string;
	readonly if: string;
	readonly permissions: Record<string, string>;
	readonly env: Record<string, string>;
	readonly steps: CiStep[];
	readonly "continue-on-error"?: unknown;
}

test("the MinIO job is isolated and can fail (#485)", () => {
	const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
	const { jobs } = Bun.YAML.parse(ci) as { jobs: Record<string, CiJob> };
	const job = jobs["storage-s3"] as CiJob;
	expect(job.name).toBe("Storage (s3Storage against MinIO)");
	expect(job.if).toBe("github.workflow == 'CI'");
	expect(job.permissions).toEqual({ contents: "read" });
	expect(JSON.stringify(job)).not.toContain("secrets.");
	expect(job.env.MINIO_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
	expect(job.steps.map((step) => step.run).join("\n")).toContain(
		"docker network create --internal",
	);
	for (const one of [job, ...job.steps]) {
		expect(one["continue-on-error"]).toBeUndefined();
	}
	for (const step of job.steps) {
		if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
		if (step.uses?.startsWith("actions/checkout")) {
			expect(step.with?.["persist-credentials"]).toBe(false);
		}
	}

	// The checker of the bar takes this job, and refuses it if it may fail.
	const kit = {
		job: "storage-s3",
		test: "packages/storage/tests/s3-integration.test.ts",
	};
	const folder = fixture();
	mkdirSync(join(folder, "packages/storage/tests"), { recursive: true });
	writeFileSync(join(folder, kit.test), "");
	const problems = (workflow: string) => {
		writeFileSync(join(folder, ".github/workflows/ci.yml"), workflow);
		return problemsOf(barWith({ kit }), folder);
	};
	expect(problems(ci)).toBe("");
	const soft = ci.replace(
		"    name: Storage (s3Storage against MinIO)\n",
		"$&    continue-on-error: true\n",
	);
	expect(problems(soft)).toContain("continue-on-error");
});

test("the Mailpit job is isolated and can fail (#671)", () => {
	const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
	const { jobs } = Bun.YAML.parse(ci) as {
		jobs: Record<
			string,
			CiJob & { services: Record<string, { image: string; env: object }> }
		>;
	};
	const job = jobs["mail-smtp"] as (typeof jobs)[string];
	expect(job.name).toBe("Mail (smtpMail against Mailpit)");
	expect(job.if).toBe("github.workflow == 'CI'");
	expect(job.permissions).toEqual({ contents: "read" });
	expect(JSON.stringify(job)).not.toContain("secrets.");
	expect(job.env.MAIL_INTEGRATION).toBe("1");
	for (const service of Object.values(job.services)) {
		expect(service.image).toMatch(/@sha256:[0-9a-f]{64}$/);
		expect(service.env).toMatchObject({
			MP_SMTP_ALLOWED_RECIPIENTS: "@example\\.com$",
		});
	}
	for (const one of [job, ...job.steps]) {
		expect(one["continue-on-error"]).toBeUndefined();
	}
	for (const step of job.steps) {
		if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
		if (step.uses?.startsWith("actions/checkout")) {
			expect(step.with?.["persist-credentials"]).toBe(false);
		}
	}

	// The checker of the bar takes this job, and refuses it if it may fail.
	const kit = {
		job: "mail-smtp",
		test: "packages/mail/tests/smtp-integration.test.ts",
	};
	const folder = fixture();
	mkdirSync(join(folder, "packages/mail/tests"), { recursive: true });
	writeFileSync(join(folder, kit.test), "");
	const problems = (workflow: string) => {
		writeFileSync(join(folder, ".github/workflows/ci.yml"), workflow);
		return problemsOf(barWith({ kit }), folder);
	};
	expect(problems(ci)).toBe("");
	const soft = ci.replace(
		"    name: Mail (smtpMail against Mailpit)\n",
		"$&    continue-on-error: true\n",
	);
	expect(problems(soft)).toContain("continue-on-error");
});

test("smtpMail is stable with its evidence (#671)", () => {
	const data = readMaturity(root);
	expect(data.packages["@afora/mail"]?.entries["./smtp"]).toEqual({
		level: "stable",
		next: null,
		promoted: "27.2.0-beta.8",
		bar: {
			kit: {
				job: "mail-smtp",
				test: "packages/mail/tests/smtp-integration.test.ts",
			},
			release: "27.1.0-beta.4",
			stores: "none: one message per connection, nothing kept",
			docs: "docs/mail.md#limits",
		},
	});
	// the adapters of payments wait for a run against their services
	expect(data.packages["@afora/payments"]?.entries["./std"]).toEqual({
		level: "experimental",
		next: 671,
	});
	expect(checkMaturity(root, data)).toEqual([]);
});

test("a catalog name exported again needs no second bar (#485)", () => {
	const name: Entry = {
		level: "experimental",
		next: null,
		catalog: { thing: "stable" },
	};
	const withSibling = (sibling: Entry, source: string) => {
		const folder = fixture();
		writeFileSync(
			join(folder, "packages/demo/package.json"),
			JSON.stringify({
				name: "@afora/demo",
				exports: { ".": "./index.js", "./thing": "./thing.js" },
				afora: { services: [{ name: "thing", export: "thingService" }] },
			}),
		);
		mkdirSync(join(folder, "packages/demo/src"), { recursive: true });
		writeFileSync(join(folder, "packages/demo/src/thing.ts"), source);
		const data = dataOf(name);
		(data.packages["@afora/demo"] as { entries: object }).entries = {
			".": name,
			"./thing": sibling,
		};
		return checkMaturity(folder, data).join("\n");
	};
	const stated = { ...PROMOTED, catalog: { thing: "stable" as const } };
	const exported = "export function thingService() {}";
	const moved = "@afora/demo: a level above experimental needs its bar";
	expect(withSibling(stated, exported)).not.toContain(moved);
	expect(
		withSibling(stated, 'export { thingService } from "./std";'),
	).not.toContain(moved);
	// a bar of something else does not cover the name
	expect(withSibling(stated, "export function other() {}")).toContain(moved);
	expect(withSibling(PROMOTED, exported)).toContain(moved);
	expect(
		withSibling(
			{ level: "experimental", next: null, catalog: name.catalog },
			exported,
		),
	).toContain(moved);
});

test("the bar of s3Storage does not move localStorage (#485)", () => {
	const data = readMaturity(root);
	const entries = data.packages["@afora/storage"]?.entries as Record<
		string,
		Entry
	>;
	for (const id of ["./std", "./s3"]) {
		const entry = entries[id] as Entry;
		entries[id] = {
			...entry,
			catalog: { ...entry.catalog, localStorage: "stable" },
		};
	}
	expect(checkMaturity(root, data).join("\n")).toContain(
		"@afora/storage/std: a level above experimental needs its bar",
	);
});

test("every part of #670 says what is missing (#670)", () => {
	const { parts } = readMaturity(root);
	const waiting = Object.entries(parts).filter(([, part]) => part.next === 670);
	expect(waiting.map(([name]) => name).sort()).toEqual([
		"delivery",
		"idempotency",
		"jobs",
		"queues",
		"schedules",
		"subscriptions",
	]);
	for (const [, part] of waiting) expect(part.missing).toContain("Missing:");
});

test("every rag entry says what is missing (#404)", () => {
	const entries = readMaturity(root).packages["@afora/rag"]?.entries ?? {};
	expect(Object.keys(entries)).toEqual([
		".",
		"./experimental",
		"./domain",
		"./testing",
	]);
	for (const [entry, { level, missing }] of Object.entries(entries)) {
		expect([entry, level]).toEqual([entry, "experimental"]);
		expect([entry, missing?.length ?? 0]).not.toEqual([entry, 0]);
	}
});
