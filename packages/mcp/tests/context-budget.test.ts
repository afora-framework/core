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
		afora_catalog: 390,
		afora_schema: 140,
		afora_spec_read: 155,
		afora_project: 730,
		afora_extract: 400,
		afora_spec_validate: 670,
		afora_spec_upsert: 765,
		afora_spec_remove: 325,
		afora_spec_write: 225,
		afora_generate: 350,
		afora_diagram: 440,
		afora_docs: 240,
	} as Record<string, number>,
	instructions: 190,
	resources: {
		"afora://spec/schema": 40_000,
		"afora://catalog": 8_800,
		"afora://spec/guide": 7_300,
	} as Record<string, number>,
	/** Every tool definition together. */
	totalTools: 4_830,
	/** The tools, the instructions, the guide and the catalog. */
	firstCall: 21_300,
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
			`first call: ${measure.firstCall.tokens} tokens, budget ${BUDGET.firstCall}`,
		).toBe(
			`first call: ${Math.min(measure.firstCall.tokens, BUDGET.firstCall)} tokens, budget ${BUDGET.firstCall}`,
		);
	});
});
