import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sliceOf, specGraphOf, specOfNodes } from "@afora/codegen";
import {
	type ContextItem,
	type ContextMeasure,
	measureContext,
	SAMPLE_PROJECT,
} from "../scripts/context-budget";
import { toolsOf } from "../src/tools";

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
		// Lowered from 230 (#466).
		// Lowered from 220 (#475).
		afora_catalog: 216,
		afora_schema: 140,
		// Raised from 140 on purpose: `derived` (#466) shows what a spec leaves out,
		// which is about a sixth of it, when an agent has to see it.
		// Raised from 170 with `about` (#468).
		afora_spec_read: 177,
		// A route table in, a draft of the spec out (#467).
		afora_from_contract: 155,
		afora_project: 275,
		afora_extract: 220,
		// The tools that take `spec` lowered, 240 to 222 here, with a shorter line on it (#468).
		afora_spec_validate: 222,
		// Raised from 300 and 210 on purpose: `generate` (phase 4) writes and
		// generates in one call, which saves a turn of every tool definition.
		// Lowered from 340: it no longer sends an agent to a page of the docs (#466).
		// Raised from 328 on purpose: `draft`, `answers` and `upserts` write what
		// afora_from_contract compiled, in place of a spec of about 700 tokens (#467).
		// Raised from 390 with `replace` of afora_spec_upsert (#467).
		// Raised from 414 with `ops` and `accept`: a change then sends the change, not the declaration (#468).
		// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
		afora_spec_upsert: 456,
		// Raised from 245 with the kind `view` (#354).
		afora_spec_remove: 255,
		afora_spec_write: 235,
		afora_generate: 193,
		afora_diagram: 270,
		// Raised with afora_diff (#273).
		afora_diff: 115,
		// Raised from 165 on purpose: `need` (#465) answers with a card of about
		// 300 tokens where an agent read a page of thousands.
		afora_docs: 195,
		// New with search over the project and the docs (#399): query, scope,
		// kinds, limit and expand. Its output schema goes to no model request.
		afora_search: 212,
	} as Record<string, number>,
	// Raised from 110 on purpose (#463): the lines are those of CLAUDE.md,
	// AGENTS.md and the Cursor rule, and say which call to make for a new
	// application and for a change. The guide shrank by as much, so the lean
	// call costs what it did.
	// Raised from 122 with afora_from_contract in the line on a new application (#467).
	instructions: 137,
	/**
	 * The instructions of a server started with `--app`: one sentence more,
	 * telling an agent to write TypeScript and not an afora.json.
	 */
	// Raised from 150 with the same line (#467).
	instructionsWithApp: 165,
	resources: {
		// Lowered from 40_000 and 8_800: the JSON resources carry no indentation (#464).
		// Raised from 18_500 with the scope of a repository (#352).
		// Raised once, to 21_000, for the whole of 27.2.0 beta 2: jobs, queues,
		// schedules, subscriptions, idempotency and tenant access enter the schema.
		// Agents read the outline of a spec and not the schema since #466.
		// Raised from 21_000 for beta 3: expressions, `when`, `cases`, `each` and
		// sequences enter the schema (#358, #359, #360, #353), then `catch` and
		// `retry` (#361). Raised for beta 4: computed values (#609), the step
		// `increment` (#605) and the `limits` of a use case (#276).
		// Raised from 22_100 with the `change` of several keys, `clear` and
		// `clearable` (#357, #418).
		// Raised from 22_500 with the step `patch` (#608).
		// Raised from 22_700 with `include` (#355).
		// Raised from 23_050 with `views` (#354).
		// Raised from 23_600 with the step try (#607).
		// Raised from 23_800 with the step service (#356).
		// Raised from 23_990 with `derive` of a record and an entity (#416).
		// Raised with `teams` and the use cases that name one (#643).
		// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
		// Raised with `formulas` of an entity and `resources` of a command (#652).
		// Raised from 25_000 with `names` of a resource (#652).
		// Raised with the three use cases of a password reset and the plugin of their links (#666).
		// Raised with the four use cases, the plugin and the card of a verified email (#667).
		// Raised with `replace`, `before` and `after` of a formula (#690).
		// Raised with the sink `messages` (#489) and `audit` (#367), beside the parts of a formula an application replaces (#690).
		// Raised from 26_260 with `presentation` (#368).
		// Raised with the sink `messages` (#489), beside the parts of a formula an application replaces (#690).
		// Raised with the five use cases of files: export, import and their jobs (#665).
		// Raised from 26_498 with `parts` of a use case (#675), and with
		// `languages` and the localized field (#677).
		// Raised from 26_680 with `flags` and `access.flag` (#373).
		// Raised from 26_930 with `route.cache` (#657), with the sinks `sitemap`
		// and `feed` (#679), and with `notifications`, `notificationChannels` and
		// `recipients` (#372).
		// Raised from 28_122 with `experimental` (#695) and `events.onRestore` (#913).
		// Raised from 28_242 with `access.secondFactor` (#668).
		// Raised with the standard use case `report` and `give` on an include (#663).
		// Raised from 28_304 with `methods` of a service (#356).
		// Raised from 28_416 with the standard use case `report` and `give` on an include (#663).
		"afora://spec/schema": 28_507,
		// Raised from 6_100 with the kind `holds` (#363).
		// Raised from 6_110 with the kind `sequence` (#353).
		// Raised from 6_180 with the plugin and the three use cases of the email link (#560).
		// Raised from 6_640 with the action `patch` (#608).
		// Raised with the two exceptions of a view (#354).
		// Raised with the record plugin of the members of a team (#643).
		// Raised with `teams` and the use cases that name one (#643).
		// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
		// Raised with the section `formulas` (#652).
		// Raised with the three use cases of a password reset and the plugin of their links (#666).
		// Raised with the four use cases, the plugin and the card of a verified email (#667).
		// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
		// Raised with the use cases of a second factor, its plugin and their card (#668).
		// Raised with the option `search` of a list (#660).
		// Raised with the action `aggregate` (#663).
		// Raised with the writes over many rows (#664).
		// Raised with full-text search: its action, use case and formula (#662).
		// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
		// Raised with the sink `messages` (#489).
		// Raised with the five use cases of files: export, import and their jobs (#665).
		// Raised from 10_677 with the core exception `CallAborted` (#675).
		// Raised from 10_684 with the option `omit` of the standard update (#676).
		// Raised with the sinks `sitemap` and `feed` (#679).
		// Raised with the standard use case `report` and `give` on an include (#663).
		"afora://catalog": 10_796,
		// Raised from 1_650 on purpose: one sentence tells an agent on a project
		// written in code (`--app`) to write TypeScript and not an afora.json,
		// which beta 6 had left out and beta 5 said. The guide is the same for
		// every project, so a spec project pays these tokens too.
		// Raised from 1_680 with the list of cards (#465): a card asked for by its
		// id costs about 300 tokens, the page it stands for thousands.
		// Lowered from 1_960: no table of pages, and an example without what is derived (#466).
		// Raised from 1_850: an output that lists `commands` serves only those (#466).
		// Raised from 1_865: `idempotency` among the top-level keys (#371).
		// Raised from 1_865 with the keys queues and jobs (#486).
		// Raised from 1_870: the three keys together (#371, #486).
		// Raised with the key `teams` and its card (#643).
		// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
		// Raised with the card of a password reset (#666).
		// Raised with the four use cases, the plugin and the card of a verified email (#667).
		// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
		// Raised with the names of five more standard formulas, and of their cards (#655).
		// Raised with the use cases of a second factor, its plugin and their card (#668).
		// Raised with the card of `searchable` (#662).
		"afora://spec/guide": 2_010,
	} as Record<string, number>,
	/** Every tool definition together. */
	// Raised from 2_680 with afora_docs (#465).
	// Raised from 2_710 with `derived` of afora_spec_read (#466).
	// Lowered from 2_740 with the descriptions of the tools (#466).
	// Raised from 2_730 with afora_from_contract and the draft of afora_spec_upsert:
	// a brief with a route table then takes about 3 requests where it took 26 (#467).
	// Raised from 2_940 with `replace` of afora_spec_upsert (#467).
	// Lowered from 2_972 with the line on `spec` (#468).
	// Raised from 2_945 with the kind `view` in the tools that take one (#354).
	// Raised with afora_diff (#273).
	// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
	// Raised by the 212 tokens of afora_search (#399).
	totalTools: 3_294,
	/** The tools, the instructions, the guide and the catalog. */
	// Lowered from 13_300 with the catalog (#464).
	// Raised from 10_565 with the list of cards in the guide (#465).
	// Raised from 10_820 with `derived` of afora_spec_read (#466).
	// Lowered from 10_850 with the guide (#466).
	// Raised from 10_735 with the guide and `errors` in the options of the catalog (#466).
	// Raised from 10_790 with the kind `holds` in the catalog (#363).
	// Raised from 10_820 with the guide (#371).
	// Raised from 10_820 with the keys queues and jobs (#486).
	// Raised from 10_830 with the guide (#371, #486).
	// Raised from 10_820 with afora_from_contract (#467).
	// Raised from 11_050 with `replace` of afora_spec_upsert (#467).
	// Raised from 11_084 with the guide of #371, merged.
	// Raised from 11_088 with the kind `sequence` (#353).
	// Raised from 11_150 with the email link in the catalog (#560).
	// Raised with the two exceptions of a view (#354).
	// Raised with the record plugin of the members of a team (#643).
	// Raised with `teams` and the use cases that name one (#643).
	// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
	// Raised with the section `formulas` of the catalog (#652).
	// Raised with the three use cases of a password reset (#666).
	// Raised with the four use cases, the plugin and the card of a verified email (#667).
	// Raised with the option `filter` of a list in the catalog (#659).
	// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
	// Raised with the names of five more standard formulas, and of their cards (#655).
	// Raised with the use cases of a second factor, its plugin and their card (#668).
	// Raised with afora_diff (#273).
	// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
	// Raised with the option `search` of a list in the catalog (#660).
	// Raised with the action `aggregate` (#663).
	// Raised with the writes over many rows (#664).
	// Raised with full-text search: its action, use case and formula (#662).
	// Raised with `encrypted` and full-text search together (#197, #662).
	// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
	// Raised with the five use cases of files: export, import and their jobs (#665).
	// Raised from 15_903 with the core exception `CallAborted` (#675).
	// Raised from 15_910 with `omit` of the standard update (#676).
	// Raised by the 212 tokens of afora_search (#399).
	// Raised with the sinks `sitemap` and `feed` (#679).
	// Raised with the standard use case `report` and `give` on an include (#663).
	firstCall: 16_233,
	/** The tools, the instructions and the guide: the catalog read by section. */
	// Raised from 4_420 with the guide, for the same sentence.
	// Raised from 4_450 with afora_docs (#465).
	// Raised from 4_490 with the list of cards in the guide (#465).
	// Raised from 4_780 with `derived` of afora_spec_read (#466).
	// Lowered from 4_810 with the guide (#466).
	// Raised from 4_695 with the guide (#466).
	// Raised from 4_710 with the guide (#371).
	// Raised from 4_710 with the keys queues and jobs (#486).
	// Raised from 4_720 with the guide (#371, #486).
	// Raised from 4_710 with afora_from_contract (#467).
	// Raised from 4_940 with `replace` of afora_spec_upsert (#467).
	// Raised from 4_975 with the guide of #371, merged.
	// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
	// Raised with the card of a password reset (#666).
	// Raised with the four use cases, the plugin and the card of a verified email (#667).
	// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
	// Raised with the names of five more standard formulas, and of their cards (#655).
	// Raised with the use cases of a second factor, its plugin and their card (#668).
	// Raised with afora_diff (#273).
	// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
	// Raised with the card of `searchable` (#662).
	// Raised by the 212 tokens of afora_search (#399).
	leanCall: 5_438,
	/** The lean call of a server started with `--app`. */
	// Raised from 4_500 with afora_docs (#465).
	// Raised from 4_530 with the list of cards in the guide (#465).
	// Raised from 4_820 with `derived` of afora_spec_read (#466).
	// Lowered from 4_850 with the guide (#466).
	// Raised from 4_735 with the guide (#466).
	// Raised from 4_750 with the guide (#371, #486).
	// Raised from 4_750 with afora_from_contract (#467).
	// Raised from 4_970 with `replace` of afora_spec_upsert (#467).
	// Raised from 5_005 with the guide of #371, merged.
	// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
	// Raised with the card of a password reset (#666).
	// Raised with the four use cases, the plugin and the card of a verified email (#667).
	// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
	// Raised with the names of five more standard formulas, and of their cards (#655).
	// Raised with the use cases of a second factor, its plugin and their card (#668).
	// Raised with afora_diff (#273).
	// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
	// Raised with the card of `searchable` (#662).
	// Raised by the 212 tokens of afora_search (#399).
	leanCallWithApp: 5_466,
};

const limitOf = (item: ContextItem): number | undefined =>
	item.kind === "tool"
		? BUDGET.tools[item.name]
		: item.kind === "resource"
			? BUDGET.resources[item.name]
			: BUDGET.instructions;

test("afora_probe costs a client nothing until the server is started with it (#468)", () => {
	const tools = toolsOf();
	const toolsWithProbe = toolsOf({ probe: true });
	const listed = (all: readonly { readonly name: string }[]) =>
		all.map(({ name }) => name);
	expect(listed(tools)).not.toContain("afora_probe");
	expect(listed(toolsWithProbe)).toEqual([...listed(tools), "afora_probe"]);
	const { name, description, inputSchema } = toolsWithProbe.at(
		-1,
	) as (typeof tools)[number];
	const text = JSON.stringify({ name, description, inputSchema });
	expect(Math.ceil(text.length / 4)).toBeLessThanOrEqual(90);
});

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

describe("the context the server costs an agent on a project written in code (--app)", async () => {
	const plain: ContextMeasure = await measureContext();
	const measure: ContextMeasure = await measureContext(undefined, {
		app: "src/app.ts#App",
	});
	const instructions = (of: ContextMeasure) =>
		of.items.find((item) => item.kind === "instructions");

	test("the instructions say to stay in code, within their budget", () => {
		const text = measure.texts["instructions:instructions"] ?? "";
		expect(text).toContain("written in code (--app)");
		expect(text).toContain("do not create an afora.json");
		const tokens = instructions(measure)?.tokens ?? 0;
		expect(
			`instructions with --app: ${tokens} tokens, budget ${BUDGET.instructionsWithApp}`,
		).toBe(
			`instructions with --app: ${Math.min(tokens, BUDGET.instructionsWithApp)} tokens, budget ${BUDGET.instructionsWithApp}`,
		);
	});

	test("a spec project does not get the --app sentence in its instructions", () => {
		expect(plain.texts["instructions:instructions"]).not.toContain("--app");
		expect(instructions(plain)?.tokens ?? 0).toBeLessThan(
			instructions(measure)?.tokens ?? 0,
		);
	});

	test("the rest keeps the budgets of a spec project", () => {
		const over = measure.items.flatMap((item) => {
			if (item.kind === "instructions") return [];
			const limit = limitOf(item);
			return limit !== undefined && item.tokens > limit
				? [`${item.kind} ${item.name}: ${item.tokens} tokens, budget ${limit}`]
				: [];
		});
		expect(over).toEqual([]);
		// The lean call pays the instructions with --app, not those of a spec project.
		expect(
			`lean call with --app: ${measure.leanCall.tokens} tokens, budget ${BUDGET.leanCallWithApp}`,
		).toBe(
			`lean call with --app: ${Math.min(measure.leanCall.tokens, BUDGET.leanCallWithApp)} tokens, budget ${BUDGET.leanCallWithApp}`,
		);
	});
});

/**
 * The same, on SAMPLE_PROJECT: a spec, and the packages a real project adds
 * to the catalog (@afora/drizzle, @afora/hono, @afora/ws, @afora/mail), found
 * by discovery. The tool definitions, the instructions and the resources do
 * not depend on the project and keep the budgets above; what an agent reads
 * first through the tools grows with it and has its own.
 */
// The packages of the sample are the live package.json of packages/drizzle,
// hono, ws and mail (see writeSample): a change to their `afora` catalog field
// changes these measures, and afora_catalog has about 1% of headroom.
const SAMPLE_BUDGET = {
	// Lowered from 9_850, 420, 100, 950 and 230: results carry no indentation (#464).
	calls: {
		// Lowered from 6_560: the names by section (#466). The whole of it is `section: "all"`.
		// Raised from 705: `errors` beside each, and how to get the whole (#466).
		// Raised from 745 with the names of the email link (#560).
		// Raised from 820 with UseCaseLimitReached (#272).
		// Raised with the record plugin of the members of a team (#643).
		// Raised with `teams` and the use cases that name one (#643).
		// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
		// Raised with the three use cases of a password reset and the plugin of their links (#666).
		// Raised with the four use cases, the plugin and the card of a verified email (#667).
		// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
		// Raised with the names of five more standard formulas, and of their cards (#655).
		// Raised with the use cases of a second factor, its plugin and their card (#668).
		// Raised with the action `aggregate` (#663).
		// Raised with the writes over many rows (#664).
		// Raised with full-text search: its action, use case and formula (#662).
		// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
		// Raised with the five use cases of files: export, import and their jobs (#665).
		// Raised from 1_679 and 11_560 with `omit` of the update (#676).
		// Raised with the sinks `sitemap` and `feed` (#679).
		// Raised with the standard use case `report` and `give` on an include (#663).
		afora_catalog: 1_700,
		// Raised from 6_600 with the kind `sequence` (#353).
		// Raised from 6_670 with the email link (#560).
		// Raised from 7_130 with the action `patch` (#608).
		// Raised with the two exceptions of a view (#354).
		// Raised with the record plugin of the members of a team (#643).
		// Raised with `teams` and the use cases that name one (#643).
		// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
		// Raised with the three use cases of a password reset and the plugin of their links (#666).
		// Raised with the four use cases, the plugin and the card of a verified email (#667).
		// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
		// Raised with what the five more standard formulas are, which only this section and `formulas` say (#655).
		// Raised with the use cases of a second factor, its plugin and their card (#668).
		// Raised with the action `aggregate` (#663).
		// Raised with the writes over many rows (#664).
		// Raised with full-text search: its action, use case and formula (#662).
		// Raised with the stage `sse` (#674).
		// Raised with `encrypted` beside the stage `sse` (#197).
		// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
		// Raised with the five use cases of files: export, import and their jobs (#665).
		// Raised from 11_553 with the core exception `CallAborted` (#675).
		// Raised with the sinks `sitemap` and `feed` (#679).
		// Raised with the standard use case `report` and `give` on an include (#663).
		'afora_catalog {"section":"all"}': 11_672,
		'afora_catalog {"section":"index"}': 270,
		'afora_catalog {"section":"providers"}': 65,
		'afora_catalog {"section":"services"}': 390,
		afora_spec_read: 120,
		// The shape of the largest kind, and one of three pages a search finds (#466).
		// Raised from 1_470 with `access.tenant`, the kind `holds` (#363) and `idempotent` (#371).
		// Raised from 1_520 with the step enqueue (#486).
		// Raised from 1_540 with `versioned` on a contract (#371).
		// Raised from 1_570 with the expression an `ensure` takes (#358).
		// Raised from 1_800 with catch and retry (#361).
		// Raised from 1_930 with the step increment (#605), `limits` (#276) and `lock` (#606).
		// Raised from 2_090 with the `change` of several keys (#357).
		// Raised from 2_215 with the step `patch` (#608).
		// Raised from 2_300 with `include` (#355).
		// Raised from 2_335 with the step try (#607).
		// Raised from 2_350 with the step service (#356).
		// Raised with access.verified (#667).
		// Raised with the writes over many rows (#664).
		// Raised with live (#369).
		// Raised from 2_595 with `presentation` (#368).
		// Raised from 2_670 with `parts` (#675) and the localized field (#677)
		// together.
		// Raised from 2_680 with `flags` and `access.flag` (#373).
		// Raised from 2_720 with `route.cache` (#657).
		// Raised from 2_730 with `access.secondFactor` (#668).
		// Raised with the standard use case `report` and `give` on an include (#663).
		'afora_schema {"kind":"useCase"}': 2_761,
		'afora_docs {"search":"owner"}': 685,
	} as Record<string, number>,
	/** The lean call, then what afora_catalog answers with no arguments. */
	// Lowered from 14_300 with the catalog (#464).
	// Raised from 11_000 with the scope of a repository (#352).
	// Raised from 11_020 with the list of cards in the guide (#465).
	// Raised from 11_310 with `derived` of afora_spec_read (#466).
	// Lowered from 11_335: the names and not the whole catalog (#466).
	// Raised from 5_400 with both (#466).
	// Raised from 5_455 with the keys queues and jobs (#486).
	// Raised from 5_460 with the guide (#371, #486).
	// Raised from 5_455 with afora_from_contract (#467).
	// Raised from 5_680 with `replace` of afora_spec_upsert (#467).
	// Raised from 5_716 with the guide of #371, merged.
	// Raised from 5_720 with the kind `sequence` (#353).
	// Raised from 5_730 with the names of the email link (#560).
	// Raised with `teams` and the use cases that name one (#643).
	// Raised with the invitations of a team: four use cases, a plugin and a card (#643).
	// Raised with the three use cases of a password reset and the plugin of their links (#666).
	// Raised with the four use cases, the plugin and the card of a verified email (#667).
	// Raised with the option `filter` of a list in the catalog (#659).
	// Raised with the sessions of a caller, `sessionDevice` and their card (#669).
	// Raised with the names of five more standard formulas, and of their cards (#655).
	// Raised with the use cases of a second factor, its plugin and their card (#668).
	// Raised with afora_diff (#273).
	// Raised with `dry` of afora_spec_upsert: a change is seen before it is written (#687).
	// Raised with the writes over many rows (#664).
	// Raised with full-text search: its action, use case and formula (#662).
	// Raised with the stage `sse` (#674).
	// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
	// Raised with the sink `messages` (#489).
	// Raised with `relations` of the standard update (27.1.0-rc.4).
	// Raised with the five use cases of files: export, import and their jobs (#665).
	// Raised from 6_904 with `omit` of the standard update (#676).
	// Raised by the 212 tokens of afora_search (#399).
	// Raised with the sinks `sitemap` and `feed` (#679).
	leanCallWithCatalog: 7_141,
};

describe("the context the server costs an agent on a project that is not empty", async () => {
	const measure: ContextMeasure = await measureContext(SAMPLE_PROJECT);
	const calls = measure.items.filter((item) => item.kind === "call");

	test("every measured call has a budget, and every budget a call", () => {
		expect(calls.map((item) => item.name).sort()).toEqual(
			Object.keys(SAMPLE_BUDGET.calls).sort(),
		);
	});

	test("the discovered packages are in what is measured", () => {
		const text = measure.texts['call:afora_catalog {"section":"index"}'] ?? "";
		const sections = JSON.parse(text).sections as {
			section: string;
			entries: number;
		}[];
		const entries = (name: string) =>
			sections.find((entry) => entry.section === name)?.entries;
		// inMemory and drizzle; smtpMail.
		expect(entries("providers")).toBe(2);
		expect(entries("services")).toBe(1);
	});

	test("each call stays within its budget", () => {
		const over = calls.flatMap((item) => {
			const limit = SAMPLE_BUDGET.calls[item.name] ?? 0;
			return item.tokens > limit
				? [
						`${item.name}: ${item.tokens} tokens (${item.chars} chars), budget ${limit}`,
					]
				: [];
		});
		expect(over).toEqual([]);
	});

	test("what does not depend on the project keeps the budgets of an empty one", () => {
		const over = measure.items.flatMap((item) => {
			if (item.kind === "call") return [];
			const limit = limitOf(item);
			return limit !== undefined && item.tokens > limit
				? [`${item.kind} ${item.name}: ${item.tokens} tokens, budget ${limit}`]
				: [];
		});
		expect(over).toEqual([]);
		expect(measure.leanCall.tokens).toBeLessThanOrEqual(BUDGET.leanCall);
		expect(measure.firstCall.tokens).toBeLessThanOrEqual(BUDGET.firstCall);
	});

	test("the lean call with the catalog read through the tool stays within its budget", () => {
		const catalog = calls.find((item) => item.name === "afora_catalog");
		const tokens = Math.ceil(
			(measure.leanCall.chars + (catalog?.chars ?? 0)) / 4,
		);
		expect(
			`lean call with the catalog: ${tokens} tokens, budget ${SAMPLE_BUDGET.leanCallWithCatalog}`,
		).toBe(
			`lean call with the catalog: ${Math.min(tokens, SAMPLE_BUDGET.leanCallWithCatalog)} tokens, budget ${SAMPLE_BUDGET.leanCallWithCatalog}`,
		);
	});
});

describe("a slice of the spec", () => {
	test("BuyTicket of examples/agent-built, is under 400 tokens (#475)", async () => {
		const path = "../../../examples/agent-built/afora.json";
		const spec = JSON.parse(
			await readFile(resolve(import.meta.dir, path), "utf8"),
		);
		const { nodes, names } = sliceOf(specGraphOf(spec), "BuyTicket");
		const tokens = Math.ceil(
			JSON.stringify({ ...specOfNodes(nodes), names }).length / 4,
		);
		expect(tokens).toBeLessThan(400);
	});
});

describe("the budget runs once in CI", () => {
	test("test:mcp runs this file, and CI does not run it again", async () => {
		const root = resolve(import.meta.dir, "../../..");
		const { scripts } = JSON.parse(
			await readFile(join(root, "package.json"), "utf8"),
		) as { scripts: Record<string, string> };
		expect(scripts["test:mcp"]).not.toContain("context-budget");
		const ci = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
		const runs = (script: string) =>
			ci
				.split("\n")
				.filter((line) => line.trim() === `- run: bun run ${script}`).length;
		expect(runs("test:mcp")).toBe(1);
		expect(runs("test:mcp:budget")).toBe(0);
	});
});
