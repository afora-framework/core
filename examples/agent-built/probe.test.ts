import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configure, resetRuntime } from "@afora/core";
import { testApplicationOf } from "@afora/core/testing";
import { probe } from "../../packages/mcp/src/probe-checks.ts";
import {
	type BriefVersion,
	EVAL_JWT_SECRET,
	evaluate,
	type Handler,
	type Invariant,
	invariantsOf,
} from "./eval/invariants.ts";

/**
 * `afora_probe` reads what to check from the application; the invariants of
 * the evaluation are written by hand from the brief. They share no code, so
 * that they agree on every recorded run says something of both.
 */
const RUNS = join(import.meta.dir, "runs");

/** The invariant of the brief each kind of check of the probe stands for. */
const INVARIANT = {
	access: "ownership",
	owner: "ownership",
	input: "undeclared",
	conflict: "unique",
	masked: "sensitive",
	errors: "problems",
	limit: "concurrency",
} as const satisfies Record<string, Invariant>;

/** Argon2 in shape and not in cost: a hundred applications sign up a dozen callers each. */
const hash = async (plain: string): Promise<string> => {
	const digest = new Bun.CryptoHasher("sha256").update(plain).digest("base64");
	return `$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$${digest.replace(/=+$/, "")}`;
};

const runs = readdirSync(RUNS)
	.filter((name) => existsSync(join(RUNS, name, "src/domain/index.ts")))
	.sort();

afterAll(resetRuntime);

test("afora_probe and the invariants agree on the recorded runs (#468)", async () => {
	process.env.JWT_SECRET = EVAL_JWT_SECRET;
	configure({
		hasher: {
			hash,
			verify: async (plain: string, held: string) =>
				(await hash(plain)) === held,
		},
	});
	const disagreements: unknown[] = [];
	const broken = new Set<string>();
	for (const name of runs) {
		const meta = JSON.parse(
			readFileSync(join(RUNS, name, "run.json"), "utf8"),
		) as { brief?: BriefVersion };
		const brief = meta.brief ?? 1;
		const { App } = await import(join(RUNS, name, "src/domain/index.ts"));
		/** The application on an empty store in memory, whatever it was built for. */
		const start = async (): Promise<Record<string, Handler>> => {
			const { outputs } = await testApplicationOf(App);
			return Object.fromEntries(
				Object.entries(
					outputs as Record<string, { build(): { fetch: Handler } }>,
				).map(([output, held]) => {
					const built = held.build();
					return [output, (request: Request) => built.fetch(request)];
				}),
			);
		};
		const [handler] = Object.values(await start());
		const { passed } = await evaluate(handler as Handler, brief, { checks: 2 });
		const { failed, skipped } = await probe({
			description: App.describe(),
			handlers: await start(),
			env: process.env,
		});
		const found = new Set<Invariant>(
			failed.map(({ check }) => INVARIANT[check]),
		);
		for (const invariant of invariantsOf(brief)) {
			if (passed[invariant] === false) broken.add(invariant);
			if (passed[invariant] === found.has(invariant)) {
				disagreements.push({ name, invariant, failed });
			}
		}
		if (skipped.length > 0) disagreements.push({ name, skipped });
	}
	expect(disagreements).toEqual([]);
	// The agreement is on failures too, not only on runs where all holds.
	expect([...broken].sort()).toEqual(["concurrency", "problems"]);
	expect(runs.length).toBeGreaterThan(100);
}, 180_000);
