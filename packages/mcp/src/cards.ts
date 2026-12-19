/**
 * Cards: a rule of at most two lines and a partial `afora.json`, written in the
 * markdown of the page that covers the topic and marked with comments (hidden on
 * the page, so the fragment shows as its JSON block):
 *
 *     <!-- card: owner-check | keywords: owner, own, forbidden | names: Post=entity, Posts=repository -->
 *     A rule of at most two lines.
 *
 *     ```json afora:partial
 *     { "repositories": { "Posts": { "entity": "Post", "actions": ["findById"] } } }
 *     ```
 *     <!-- /card -->
 *
 * `names` lists the declaration names of the fragment that stand for a
 * declaration of that kind, so that a reader can swap in those of the current
 * spec. The lookup, ranking and section reading belong to the tool, not here.
 */

/** The kinds of declaration of `afora.json` a card name can stand for. */
export const CARD_KINDS = [
	"property",
	"blueprint",
	"record",
	"entity",
	"environment",
	"repository",
	"exception",
	"useCase",
	"command",
	"output",
] as const;

type CardKind = (typeof CARD_KINDS)[number];

export interface Card {
	/** Kebab-case, unique across every page. */
	readonly id: string;
	readonly keywords: readonly string[];
	/** Declaration name of the fragment -> the kind of declaration it stands for. */
	readonly names: Readonly<Record<string, CardKind>>;
	/** The rule: at most two lines. */
	readonly rule: string;
	/** A partial afora.json. */
	readonly fragment: Readonly<Record<string, unknown>>;
}

const OPEN = /^<!--\s*card:\s*(.*?)\s*-->\s*$/;
const CLOSE = /^<!--\s*\/card\s*-->\s*$/;
const FENCE = /^```json(?:\s.*)?$/;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function fail(id: string, message: string): never {
	throw new Error(`Card "${id}": ${message}`);
}

function headerOf(text: string): Pick<Card, "id" | "keywords" | "names"> {
	const [id = "", ...parts] = text.split("|").map((part) => part.trim());
	if (!ID.test(id)) fail(id, "the id must be kebab-case");
	let keywords: string[] | undefined;
	let names: Record<string, CardKind> = {};
	const seen = new Set<string>();
	for (const part of parts) {
		const colon = part.indexOf(":");
		const key = colon < 0 ? part : part.slice(0, colon).trim();
		const value = colon < 0 ? "" : part.slice(colon + 1).trim();
		const items = value === "" ? [] : value.split(",").map((s) => s.trim());
		if (seen.has(key)) fail(id, `repeats "${key}" in its header`);
		seen.add(key);
		if (key === "keywords") {
			keywords = items.filter((item) => item !== "");
		} else if (key === "names") {
			names = {};
			for (const item of items) {
				const [name, kind, ...rest] = item.split("=").map((s) => s.trim());
				if (
					!name ||
					!kind ||
					rest.length > 0 ||
					!(CARD_KINDS as readonly string[]).includes(kind)
				) {
					fail(id, `"${item}" in names is not <Name>=<kind>`);
				}
				names[name] = kind as CardKind;
			}
		} else {
			fail(id, `unknown header "${key}"`);
		}
	}
	if (!keywords || keywords.length === 0) fail(id, "keywords are required");
	return { id, keywords, names };
}

/** Anything that looks like a card marker, so that a typo is an error and not a card that silently is not there. */
const LOOKS_LIKE_MARKER = /^\s*<!--.*\bcard\b|^\s*<!--\s*\/\s*card\b/i;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;

const MAX_RULE_LINES = 2;

/**
 * Every card of a markdown text, in order. Throws on a malformed one, on a line
 * that looks like a card marker and is not one (a capital letter, a missing
 * colon, a header split over lines, text after `-->`, an orphan close), on a
 * duplicate id, an empty fragment and a rule of more than two lines. Markers
 * inside a fenced example are ignored.
 */
export function cardsOf(markdown: string): Card[] {
	const cards: Card[] = [];
	const lines = markdown.split(/\r?\n/);
	let fence: string | undefined;
	for (let at = 0; at < lines.length; at++) {
		const top = lines[at] as string;
		const opened = FENCE_OPEN.exec(top);
		if (fence !== undefined) {
			const marker = opened?.[1];
			if (
				marker &&
				marker[0] === fence[0] &&
				marker.length >= fence.length &&
				top.trim() === marker
			) {
				fence = undefined;
			}
			continue;
		}
		if (opened) {
			fence = opened[1];
			continue;
		}
		const open = OPEN.exec(top);
		if (!open) {
			if (CLOSE.test(top)) {
				throw new Error(`Line ${at + 1}: <!-- /card --> closes no card.`);
			}
			if (LOOKS_LIKE_MARKER.test(top)) {
				throw new Error(
					`Line ${at + 1}: "${top.trim()}" is not a valid card marker.`,
				);
			}
			continue;
		}
		const header = headerOf(open[1] as string);
		if (cards.some((card) => card.id === header.id)) {
			fail(header.id, "is declared twice");
		}
		const rule: string[] = [];
		let fragment: string[] | undefined;
		let closed = false;
		for (at++; at < lines.length; at++) {
			const line = lines[at] as string;
			if (CLOSE.test(line)) {
				closed = true;
				break;
			}
			if (OPEN.test(line) || LOOKS_LIKE_MARKER.test(line)) {
				fail(header.id, "is not closed by <!-- /card -->");
			}
			if (FENCE.test(line)) {
				if (fragment) fail(header.id, "has more than one JSON block");
				fragment = [];
				for (at++; at < lines.length; at++) {
					if ((lines[at] as string).startsWith("```")) break;
					fragment.push(lines[at] as string);
				}
				continue;
			}
			if (!fragment && line.trim() !== "") rule.push(line.trim());
			else if (fragment && line.trim() !== "") {
				fail(header.id, "has text after its JSON block");
			}
		}
		if (!closed) fail(header.id, "is not closed by <!-- /card -->");
		if (rule.length === 0) fail(header.id, "has no rule");
		if (rule.length > MAX_RULE_LINES) {
			fail(
				header.id,
				`has a rule of ${rule.length} lines, at most ${MAX_RULE_LINES}`,
			);
		}
		if (!fragment) fail(header.id, "has no JSON block");
		let parsed: unknown;
		try {
			parsed = JSON.parse(fragment.join("\n"));
		} catch (error) {
			fail(
				header.id,
				`its JSON block does not parse: ${(error as Error).message}`,
			);
		}
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed) ||
			Object.keys(parsed).length === 0
		) {
			fail(header.id, "its JSON block must be a non-empty object");
		}
		cards.push({
			...header,
			rule: rule.join("\n"),
			fragment: parsed as Record<string, unknown>,
		});
	}
	return cards;
}
