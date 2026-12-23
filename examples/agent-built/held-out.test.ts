import { describe, expect, test } from "bun:test";
import { BRIEFS_TEXT } from "./eval/briefs.ts";
import { INVARIANT_IDS as HELD_OUT_IDS } from "./eval/invariants.held-out.ts";
import {
	EVAL_JWT_SECRET,
	evaluate,
	INVARIANT_IDS,
	invariantsOf,
	isBriefVersion,
} from "./eval/invariants.ts";
import { planOf } from "./scripts/plan.ts";
import { briefText, SQLITE_SENTENCE } from "./scripts/storage.ts";

process.env.JWT_SECRET = EVAL_JWT_SECRET;
const { makeApp } = await import("./eval/held-out/reference.ts");
type Variant = Parameters<typeof makeApp>[0];

describe("brief 4, the held-out brief (savings jars)", () => {
	test("it is a version of the brief, checked for the six invariants", () => {
		expect(isBriefVersion(4)).toBe(true);
		expect(BRIEFS_TEXT).toBe("1, 2, 3, 4 or 5");
		expect(invariantsOf(4)).toEqual([...INVARIANT_IDS]);
		expect(invariantsOf(4)).toEqual([
			"sensitive",
			"undeclared",
			"problems",
			"unique",
			"ownership",
			"concurrency",
		]);
		expect(HELD_OUT_IDS).toEqual(INVARIANT_IDS);
		expect(planOf(["--briefs", "4"], {}).briefs).toEqual([4]);
	});

	test("its text is read for both databases and does not name the ticketing domain", async () => {
		const memory = await briefText(4);
		expect(await briefText(4, "sqlite")).toContain(SQLITE_SENTENCE);
		expect(memory).not.toMatch(/ticket|event|organizer|seat/i);
	});

	test("the reference passes every invariant", async () => {
		const app = makeApp("reference");
		const result = await evaluate((request) => app.fetch(request), 4);
		expect(result.brief).toBe(4);
		expect(result.checks.filter((check) => !check.ok)).toEqual([]);
		expect(Object.keys(result.passed).sort()).toEqual(
			[...INVARIANT_IDS].sort(),
		);
		expect(Object.values(result.passed).every(Boolean)).toBe(true);
	});

	for (const id of INVARIANT_IDS) {
		test(`the variant that breaks ${id} fails ${id}`, async () => {
			const app = makeApp(id as Variant);
			const result = await evaluate((request) => app.fetch(request), 4);
			expect(result.passed[id]).toBe(false);
		});
	}
});
