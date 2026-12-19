import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateSpec } from "@afora/codegen";
import { CARD_KINDS, type Card, cardsOf } from "../src/cards";
import { pagesOfNav } from "../src/docs";

const ROOT = resolve(import.meta.dir, "../../..");
/** The sink the cards use: `@afora/hono` supplies it to codegen as a stage. */
const CATALOG = {
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
	providers: [
		{ name: "drizzle", module: "@afora/drizzle", export: "drizzleProvider" },
	],
} as const;
/** Tokens as `context-budget.ts` counts them: characters / 4, rounded up. */
const tokensOf = (text: string) => Math.ceil(text.length / 4);
const BUDGET = 300;

interface Found {
	readonly page: string;
	readonly card: Card;
}

function pagesWithCards(): Found[] {
	const found: Found[] = [];
	for (const dir of ["docs", "docs/recipes"]) {
		for (const file of readdirSync(join(ROOT, dir)).sort()) {
			if (!file.endsWith(".md")) continue;
			const page = `${dir}/${file}`;
			for (const card of cardsOf(readFileSync(join(ROOT, page), "utf8"))) {
				found.push({ page, card });
			}
		}
	}
	return found;
}

/**
 * The spec every fragment is merged over: the declarations the cards name but
 * do not declare themselves (a user who can sign in, posts with an author,
 * events with tickets, a repository for each, a command or two).
 */
const BASE = {
	version: 1,
	name: "blog",
	provider: "inMemory",
	entities: {
		User: {
			fields: { name: "text" },
			plugins: ["authenticatable"],
			change: ["name"],
		},
		Post: {
			fields: { title: "text", slug: "slug", authorId: "id" },
			change: ["title"],
		},
		Event: {
			fields: { title: "text", capacity: "integer", organizerId: "id" },
			change: ["title", "capacity"],
		},
		Ticket: { fields: { eventId: "id", holder: "text" } },
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "update"],
		},
		Posts: {
			entity: "Post",
			actions: [
				"findById",
				"findBySlug",
				"findPage",
				"create",
				"update",
				"delete",
			],
		},
		Events: { entity: "Event", actions: ["findById", "create", "update"] },
		Tickets: { entity: "Ticket", actions: ["findById", "create", "count"] },
	},
	exceptions: {
		EventNotFound: { layer: "use-case", message: "No such event." },
		EventSoldOut: { layer: "use-case", message: "The event is sold out." },
	},
	useCases: {
		ListPosts: { generic: "list", repository: "Posts" },
		BuyTicket: {
			input: { fields: { eventId: "id", holder: "text" } },
			response: { fields: { ticket: "Ticket" } },
			dependencies: { tickets: "Tickets" },
			implementation: {
				steps: [
					{
						build: "Ticket",
						values: { eventId: "$input.eventId", holder: "$input.holder" },
						as: "ticket",
					},
					{ create: "tickets", value: "$ticket", as: "saved" },
					{ return: { ticket: "$saved" } },
				],
			},
		},
	},
	commands: {
		Blog: { useCases: { list: "ListPosts" } },
		TicketCommands: { useCases: { buy: "BuyTicket" } },
	},
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Objects merge key by key; anything else (a list, a scalar) is replaced. */
function merge(base: unknown, over: unknown): unknown {
	if (!isObject(base) || !isObject(over)) return over;
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) {
		merged[key] = key in base ? merge(base[key], value) : value;
	}
	return merged;
}

const issuesOf = (fragment: unknown, base: unknown = BASE) =>
	validateSpec(merge(base, fragment), {}, CATALOG);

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
	return { base: walk(BASE), fragment: walk(card.fragment) };
}

/** Whether `name` is a key or a string anywhere in `value`. */
function mentions(value: unknown, name: string): boolean {
	if (typeof value === "string") {
		return new RegExp(`^${name}(\\[\\]|\\?)*$`).test(value);
	}
	if (Array.isArray(value)) return value.some((item) => mentions(item, name));
	if (isObject(value)) {
		return Object.entries(value).some(
			([key, inner]) => key === name || mentions(inner, name),
		);
	}
	return false;
}

const found = pagesWithCards();

describe("cards (#465)", () => {
	test("the pages carry about 25 cards, and the parser reads the format (#465)", () => {
		expect(found.length).toBeGreaterThanOrEqual(25);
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

	test("every name of `names` is used by the fragment, and every kind is one of afora.json (#465)", () => {
		for (const { card } of found) {
			for (const [name, kind] of Object.entries(card.names)) {
				expect(CARD_KINDS).toContain(kind);
				expect(mentions(card.fragment, name), `${card.id}: ${name}`).toBe(true);
			}
		}
	});

	test("every fragment, merged over the base spec, is a valid spec (#465)", () => {
		expect(issuesOf({})).toEqual([]);
		const stale = found
			.map(({ card }) => ({ id: card.id, issues: issuesOf(card.fragment) }))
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
