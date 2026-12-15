import { describe, expect, test } from "bun:test";
import {
	type ContextItem,
	type ContextMeasure,
	measureContext,
} from "../scripts/context-budget";

/**
 * The most each item may cost, in estimated tokens (characters / 4), as
 * `bun scripts/context-budget.ts` measures it. A limit is lowered when an
 * item shrinks, and raised only on purpose, with a comment saying why: the
 * tool definitions go with every request an agent makes, so each token here
 * is paid on every turn.
 */
const BUDGET = {
	tools: {
		// Raised from 110 on purpose: `section` and `name` (phase 3) let an agent
		// read the catalog by section instead of whole, which saves far more.
		afora_catalog: 230,
		afora_schema: 140,
		afora_spec_read: 140,
		afora_project: 275,
		afora_extract: 220,
		afora_spec_validate: 240,
		// Raised from 300 and 210 on purpose: `generate` (phase 4) writes and
		// generates in one call, which saves a turn of every tool definition.
		afora_spec_upsert: 340,
		afora_spec_remove: 265,
		afora_spec_write: 250,
		afora_generate: 215,
		afora_diagram: 270,
		afora_docs: 165,
	} as Record<string, number>,
	instructions: 110,
	resources: {
		"afora://spec/schema": 40_000,
		"afora://catalog": 8_800,
		// Raised from 1_650 on purpose: one sentence tells an agent on a project
		// written in code (`--app`) to write TypeScript and not an afora.json,
		// which beta 6 had left out and beta 5 said.
		"afora://spec/guide": 1_680,
	} as Record<string, number>,
	/** Every tool definition together. */
	totalTools: 2_680,
	/** The tools, the instructions, the guide and the catalog. */
	firstCall: 13_300,
	/** The tools, the instructions and the guide: the catalog read by section. */
	// Raised from 4_420 with the guide, for the same sentence.
	leanCall: 4_450,
};

const limitOf = (item: ContextItem): number | undefined =>
	item.kind === "tool"
		? BUDGET.tools[item.name]
		: item.kind === "resource"
			? BUDGET.resources[item.name]
			: BUDGET.instructions;

describe("the context the server costs an agent", async () => {
	const measure: ContextMeasure = await measureContext();

	test("every tool and resource has a budget", () => {
		const missing = measure.items
			.filter((item) => limitOf(item) === undefined)
			.map((item) => `${item.kind} ${item.name}`);
		expect(missing).toEqual([]);
	});

	test("every budget names an item the server has", () => {
		const names = new Set(measure.items.map((item) => item.name));
		const stale = [
			...Object.keys(BUDGET.tools),
			...Object.keys(BUDGET.resources),
		].filter((name) => !names.has(name));
		expect(stale).toEqual([]);
	});

	test("each item stays within its budget", () => {
		const over = measure.items.flatMap((item) => {
			const limit = limitOf(item);
			return limit !== undefined && item.tokens > limit
				? [
						`${item.kind} ${item.name}: ${item.tokens} tokens (${item.chars} chars), budget ${limit}`,
					]
				: [];
		});
		expect(over).toEqual([]);
	});

	test("the tools together and the first call stay within their budgets", () => {
		expect(
			`tools: ${measure.tools.tokens} tokens, budget ${BUDGET.totalTools}`,
		).toBe(
			`tools: ${Math.min(measure.tools.tokens, BUDGET.totalTools)} tokens, budget ${BUDGET.totalTools}`,
		);
		expect(
			`lean call: ${measure.leanCall.tokens} tokens, budget ${BUDGET.leanCall}`,
		).toBe(
			`lean call: ${Math.min(measure.leanCall.tokens, BUDGET.leanCall)} tokens, budget ${BUDGET.leanCall}`,
		);
		expect(
			`first call: ${measure.firstCall.tokens} tokens, budget ${BUDGET.firstCall}`,
		).toBe(
			`first call: ${Math.min(measure.firstCall.tokens, BUDGET.firstCall)} tokens, budget ${BUDGET.firstCall}`,
		);
	});
});
