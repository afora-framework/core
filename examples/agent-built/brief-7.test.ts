import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	EVAL_JWT_SECRET,
	type Evaluation,
	evaluate,
	type Invariant,
	invariantsOf,
} from "./eval/invariants.ts";
import { type Careless, tenantsApp } from "./eval/reference/tenants.ts";
import { evaluateAfora } from "./eval/run.ts";
import { readCalls, replay } from "./scripts/replay.ts";
import {
	briefText,
	MEMORY_SENTENCE,
	SQLITE_SENTENCE,
} from "./scripts/storage.ts";

setDefaultTimeout(180_000);

const TMP = join(import.meta.dir, ".tmp", `brief-7-${process.pid}`);
const CALLS = join(import.meta.dir, "eval/reference/tenants.calls.json");
afterAll(() => rm(TMP, { recursive: true, force: true }));

// the brief has the signing secret read from JWT_SECRET
process.env.JWT_SECRET = EVAL_JWT_SECRET;

const INVARIANTS_OF_7: readonly Invariant[] = [
	"sensitive",
	"undeclared",
	"problems",
	"unique",
	"isolation",
	"seats",
];

/** Each careless flag of the reference, and the one invariant it fails. */
const CARELESS: Readonly<Record<Careless, Invariant>> = {
	sensitive: "sensitive",
	undeclared: "undeclared",
	problems: "problems",
	unique: "unique",
	isolation: "isolation",
	roles: "isolation",
	seats: "seats",
};

const failing = ({ checks }: Evaluation) =>
	checks
		.filter(({ ok }) => !ok)
		.map(({ name, detail }) => `${name}: ${detail}`);

const broken = ({ passed }: Evaluation): Invariant[] =>
	invariantsOf(7).filter((id) => passed[id] !== true);

describe("brief 7, tenants", () => {
	test("it is checked for its own invariants, and runs on SQLite too (#699)", async () => {
		expect(invariantsOf(7)).toEqual([...INVARIANTS_OF_7]);
		expect(await briefText(7)).toContain(MEMORY_SENTENCE);
		expect(await briefText(7, "sqlite")).toContain(SQLITE_SENTENCE);
	});

	test("the reference application holds every invariant (#699)", async () => {
		const result = await evaluate(tenantsApp(), 7);
		expect(failing(result)).toEqual([]);
		for (const id of INVARIANTS_OF_7) {
			expect(result.checks.some((check) => check.invariant === id)).toBe(true);
		}
	});

	test("each careless flag fails its own invariant and no other (#699)", async () => {
		for (const [careless, invariant] of Object.entries(CARELESS)) {
			const result = await evaluate(tenantsApp(careless as Careless), 7);
			expect([careless, broken(result)]).toEqual([careless, [invariant]]);
		}
	});

	test("an application with no routes holds no invariant (#699)", async () => {
		const missing = () => new Response("Not Found", { status: 404 });
		expect(broken(await evaluate(missing, 7))).toEqual([...INVARIANTS_OF_7]);
	});

	for (const db of ["memory", "sqlite"] as const) {
		test(`the reference spec, replayed through MCP, holds every invariant in ${db} (#699)`, async () => {
			const name = `brief-7-${process.pid}-${db}`;
			const dir = join(TMP, "runs", name);
			await mkdir(dir, { recursive: true });
			const calls = await readCalls(CALLS);
			const [written] = calls;
			if (db === "sqlite" && written && "tool" in written) {
				// the provider the instructions of a SQLite run name (scripts/prompts.ts)
				(written.arguments.spec as { provider: unknown }).provider = {
					use: "drizzle",
					options: {
						db: { import: "../db.ts#db" },
						tables: { import: "../db.ts#tables" },
					},
				};
			}
			await writeFile(join(dir, "tool-calls.json"), JSON.stringify(calls));
			await writeFile(
				join(dir, "run.json"),
				JSON.stringify({ brief: 7, db, checks: 2, repairs: true }),
			);
			const project = join(TMP, `typecheck-${db}`);
			// every call succeeds as recorded, and repairs nothing (replay throws otherwise)
			await replay(calls, project, { db });
			await writeFile(
				join(project, "tsconfig.json"),
				JSON.stringify({
					extends: "../../../tsconfig.json",
					include: ["src"],
					exclude: [],
				}),
			);
			// the code the spec generates type-checks (strictly, as the project's)
			const check = Bun.spawnSync(
				["bunx", "--no-install", "tsc", "--noEmit", "-p", project],
				{ cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" },
			);
			expect(check.stdout.toString()).toBe("");
			expect(check.exitCode).toBe(0);
			try {
				const result = await evaluateAfora(name, { root: TMP });
				expect(result.error).toBeUndefined();
				expect(result.checks.filter(({ ok }) => !ok)).toEqual([]);
				expect(invariantsOf(7).every((id) => result.passed[id])).toBe(true);
			} finally {
				await rm(join(import.meta.dir, ".tmp/eval", name), {
					recursive: true,
					force: true,
				});
			}
		});
	}
});
