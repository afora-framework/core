import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_KINDS, type Card, cardsOf } from "../src/cards";
import { pagesOfNav } from "../src/docs";
import {
	baseOf,
	isObject,
	issuesOf,
	merge,
	pagesWithCards,
	ROOT,
} from "./cards-support";

/** Tokens as `context-budget.ts` counts them: characters / 4, rounded up. */
const tokensOf = (text: string) => Math.ceil(text.length / 4);
const BUDGET = 300;
/** The cards the pages carry: a card added or dropped changes this on purpose. */
const CARD_COUNT = 41;

/** What a reader does: the names of `names` replaced, in the fragment and in the spec it is merged over. */
function renamed(card: Card): { base: unknown; fragment: unknown } {
	const to = new Map(
		Object.entries(card.names).map(([name, kind], at) => [
			name,
			`Swap${at}${kind[0]?.toUpperCase()}${kind.slice(1)}`,
		]),
	);
	const walk = (value: unknown): unknown => {
		if (typeof value === "string") {
			const match = /^([A-Za-z0-9]+)((?:\[\]|\?)*)$/.exec(value);
			const name = match?.[1];
			return name && to.has(name) ? `${to.get(name)}${match[2]}` : value;
		}
		if (Array.isArray(value)) return value.map(walk);
		if (isObject(value)) {
			return Object.fromEntries(
				Object.entries(value).map(([key, inner]) => [
					to.get(key) ?? key,
					walk(inner),
				]),
			);
		}
		return value;
	};
	return { base: walk(baseOf(card.id, found)), fragment: walk(card.fragment) };
}

const found = pagesWithCards();

describe("cards (#465)", () => {
	test("the pages carry about 25 cards, and the parser reads the format (#465)", () => {
		expect(found.length).toBe(CARD_COUNT);
		const [card] = cardsOf(
			[
				"<!-- card: some-rule | keywords: a, b | names: Post=entity, Posts=repository -->",
				"First line.",
				"Second line.",
				"",
				"```json afora:partial",
				'{ "entities": { "Post": { "fields": { "title": "text" } } } }',
				"```",
				"<!-- /card -->",
			].join("\n"),
		);
		expect(card).toEqual({
			id: "some-rule",
			keywords: ["a", "b"],
			names: { Post: "entity", Posts: "repository" },
			rule: "First line.\nSecond line.",
			fragment: { entities: { Post: { fields: { title: "text" } } } },
		});
	});

	test("a malformed card is an error, not a skipped one (#465)", () => {
		const open = "<!-- card: x | keywords: a -->\nA rule.\n";
		expect(() => cardsOf(`${open}`)).toThrow("is not closed");
		expect(() => cardsOf(`${open}<!-- /card -->`)).toThrow("no JSON block");
		expect(() =>
			cardsOf(`${open}\`\`\`json\n{\n\`\`\`\n<!-- /card -->`),
		).toThrow("does not parse");
		expect(() =>
			cardsOf("<!-- card: Bad_Id | keywords: a -->\n<!-- /card -->"),
		).toThrow("kebab-case");
		expect(() =>
			cardsOf(
				"<!-- card: x | keywords: a | names: Post=table -->\n<!-- /card -->",
			),
		).toThrow("not <Name>=<kind>");
		expect(() =>
			cardsOf("<!-- card: x | names: Post=entity -->\n<!-- /card -->"),
		).toThrow("keywords are required");
	});

	test("anything that looks like a card marker and is not one is an error (#465)", () => {
		const card = (header: string, close = "<!-- /card -->") =>
			[
				header,
				"A rule of a line.",
				"",
				"```json",
				'{ "a": 1 }',
				"```",
				close,
			].join("\n");
		const ok = "<!-- card: x | keywords: a -->";
		expect(cardsOf(card(ok))).toHaveLength(1);
		for (const bad of [
			"<!-- Card: x | keywords: a -->",
			"<!-- card x | keywords: a -->",
			"  <!-- card: x | keywords: a -->",
			"<!-- card: x | keywords: a",
			"<!-- card: x | keywords: a --> trailing",
		]) {
			expect(() => cardsOf(card(bad))).toThrow();
		}
		expect(() => cardsOf(`${card(ok)}\n<!-- /card -->`)).toThrow(
			"closes no card",
		);
		expect(() => cardsOf(`${card(ok)}\n${card(ok)}`)).toThrow("twice");
		expect(() =>
			cardsOf(card("<!-- card: x | keywords: a | keywords: b -->")),
		).toThrow("repeats");
		expect(() => cardsOf(card(ok).replace('{ "a": 1 }', "{}"))).toThrow(
			"non-empty",
		);
		expect(() =>
			cardsOf(card(ok).replace("A rule of a line.", "One.\nTwo.\nThree.")),
		).toThrow("at most 2");
		// a marker in a fenced example is only an example
		const example = [
			"````md",
			card(ok),
			"````",
			"",
			"~~~",
			"<!-- card: broken",
			"~~~",
		].join("\n");
		expect(cardsOf(example)).toEqual([]);
	});

	test("ids are unique across pages (#465)", () => {
		const ids = found.map(({ card }) => card.id);
		expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
	});

	test("every card sits on a page the package ships (#465)", () => {
		const nav = JSON.parse(readFileSync(join(ROOT, "docs/nav.json"), "utf8"));
		const shipped = new Set(pagesOfNav(nav).map((page) => page.source));
		for (const { page } of found) expect(shipped.has(page)).toBe(true);
	});

	test("no card is in a page another track owns (#465)", () => {
		const pages = new Set(found.map(({ page }) => page));
		for (const page of [
			"docs/cli.md",
			"docs/building-with-an-agent.md",
			"docs/repositories.md",
		]) {
			expect(pages.has(page)).toBe(false);
		}
	});

	test("every rule is at most two lines, and every card has keywords (#465)", () => {
		for (const { card } of found) {
			expect(card.rule.split("\n").length).toBeLessThanOrEqual(2);
			expect(card.rule.length).toBeGreaterThan(20);
			expect(card.keywords.length).toBeGreaterThan(0);
		}
	});

	test(`every card stays under ${BUDGET} tokens (#465)`, () => {
		const over = found
			.map(({ card }) => ({
				id: card.id,
				tokens: tokensOf(
					JSON.stringify({
						id: card.id,
						rule: card.rule,
						fragment: card.fragment,
					}),
				),
			}))
			.filter(({ tokens }) => tokens > BUDGET);
		expect(over).toEqual([]);
	});

	test("`names` lists every declaration a fragment declares or refers to, with its kind (#465)", () => {
		const collections = {
			properties: "property",
			blueprints: "blueprint",
			records: "record",
			entities: "entity",
			environments: "environment",
			repositories: "repository",
			exceptions: "exception",
			useCases: "useCase",
			commands: "command",
			outputs: "output",
		} as const;
		expect(Object.values(collections).sort()).toEqual([...CARD_KINDS].sort());
		const kinds = new Map<string, string>();
		for (const { card } of found) {
			const merged = merge(baseOf(card.id, found), card.fragment) as Record<
				string,
				unknown
			>;
			kinds.clear();
			for (const [key, kind] of Object.entries(collections)) {
				const declared = merged[key];
				if (isObject(declared)) {
					for (const name of Object.keys(declared)) kinds.set(name, kind);
				}
			}
			const used = new Set<string>();
			const walk = (value: unknown, top: boolean) => {
				if (typeof value === "string") {
					const name = /^([A-Za-z0-9]+)(?:\[\]|\?)*$/.exec(value)?.[1];
					if (name && kinds.has(name)) used.add(name);
				} else if (Array.isArray(value)) {
					for (const item of value) walk(item, false);
				} else if (isObject(value)) {
					for (const [key, inner] of Object.entries(value)) {
						walk(inner, false);
						if (!top && kinds.has(key)) used.add(key);
						if (!top) continue;
						const declared = collections[key as keyof typeof collections];
						if (declared && isObject(inner)) {
							for (const name of Object.keys(inner)) used.add(name);
						}
					}
				}
			};
			walk(card.fragment, true);
			const expected = Object.fromEntries(
				[...used].sort().map((name) => [name, kinds.get(name)]),
			);
			expect({ id: card.id, names: card.names }).toEqual({
				id: card.id,
				names: expect.objectContaining(expected),
			});
			expect({
				id: card.id,
				extra: Object.keys(card.names).filter((name) => !used.has(name)),
			}).toEqual({ id: card.id, extra: [] });
		}
	});

	test("every fragment, merged over the base spec, is a valid spec (#465)", () => {
		expect(issuesOf({})).toEqual([]);
		const stale = found
			.map(({ card }) => ({
				id: card.id,
				issues: issuesOf(card.fragment, baseOf(card.id, found)),
			}))
			.filter(({ issues }) => issues.length > 0);
		expect(stale).toEqual([]);
	});

	test("replacing the names keeps the merged spec valid (#465)", () => {
		const stale: { id: string; issues: unknown }[] = [];
		for (const { card } of found) {
			if (Object.keys(card.names).length === 0) continue;
			const swapped = renamed(card);
			expect(swapped.fragment).not.toEqual(card.fragment);
			const issues = issuesOf(swapped.fragment, swapped.base);
			if (issues.length > 0) stale.push({ id: card.id, issues });
		}
		expect(stale).toEqual([]);
	});

	test("a fragment that names an option that does not exist fails (#465)", () => {
		const stale = {
			useCases: {
				CreatePost: {
					generic: "create",
					repository: "Posts",
					options: { ownr: { key: "authorId", context: "userId" } },
				},
			},
		};
		const issues = issuesOf(stale);
		expect(issues.length).toBeGreaterThan(0);
		expect(issues.map((issue) => issue.code)).toContain(
			"invalid_generic_option",
		);
		// the same fragment with the option spelled right is valid
		expect(
			issuesOf({
				useCases: {
					CreatePost: {
						generic: "create",
						repository: "Posts",
						options: { owner: { key: "authorId", context: "userId" } },
					},
				},
			}),
		).toEqual([]);
		// and a stale name of a declaration, a repository that does not exist, fails too
		expect(
			issuesOf({
				useCases: {
					CreatePost: { generic: "create", repository: "Articles" },
				},
			}).length,
		).toBeGreaterThan(0);
	});
});
