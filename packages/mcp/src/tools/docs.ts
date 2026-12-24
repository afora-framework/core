import { catalog, type Spec, validateSpec } from "@afora/codegen";
import { Type } from "typebox";
import { type Adapted, adaptCard, namesInScope } from "../adapt";
import { type DocPage, docsLibrary } from "../docs";
import { ToolError } from "../extract";
import { rankCards, wordsOf } from "../rank";
import {
	isCardMarker,
	sectionAt,
	sectionsOf,
	sectionText,
	slugOf,
} from "../sections";
import {
	codegenOptionsOf,
	type Project,
	readSpec,
	validateInProject,
} from "../spec-file";
import { textResult } from "../text-result";
import { json, type ToolDefinition } from "./shared";

/**
 * At most 240 characters of `line` around `term`, cut between words: around
 * the first match outside a code span when there is one (prose says more than
 * the name of an option), else around the first match.
 */
export function around(line: string, term: string): string {
	const text = line.trim();
	if (text.length <= 240) return text;
	const lower = text.toLowerCase();
	const matches: number[] = [];
	for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1))
		matches.push(at);
	const inCode = (at: number) =>
		(text.slice(0, at).match(/`/g)?.length ?? 0) % 2 === 1;
	const match = matches.find((at) => !inCode(at)) ?? matches[0] ?? 0;
	let start = Math.max(0, match - 100);
	let end = Math.min(text.length, start + 240);
	if (start > 0 && !/\s/.test(text[start - 1] ?? "")) {
		const space = text.indexOf(" ", start);
		if (space >= 0 && space < match) start = space + 1;
	}
	if (end < text.length && !/\s/.test(text[end] ?? "")) {
		const space = text.lastIndexOf(" ", end);
		if (space > match + term.length) end = space;
	}
	const slice = text.slice(start, end).trim();
	return `${start > 0 ? "..." : ""}${slice}${end < text.length ? "..." : ""}`;
}

/** A search answers at most this many pages, with this many lines of each. */
const PAGES_FOUND = 3;
const LINES_FOUND = 3;
/** Every release mentions every subject, so a search does not read it; `name` does. */
const NOT_SEARCHED = "CHANGELOG.md";
/** The pages that mention everything once: after the ones about the term, whatever they count. */
const LAST_FOUND: ReadonlySet<string> = new Set([
	"docs/reference/api.md",
	"docs/agent-guide.md",
]);

/** A page of the docs says what holds everywhere, so the README of a package that counts more comes after it. */
const DOCS_FIRST = 20;

/** The lines at `at`, those of the text before those of a code block: a sentence says more than a call. */
function textFirst(lines: readonly string[], at: readonly number[]): number[] {
	const code = new Set<number>();
	let fenced = false;
	for (const [index, line] of lines.entries()) {
		const fence = /^\s*(?:`{3,}|~{3,})/.test(line);
		if (fenced || fence) code.add(index);
		if (fence) fenced = !fenced;
	}
	return [
		...at.filter((index) => !code.has(index)),
		...at.filter((index) => code.has(index)),
	];
}

/** The afora.json of the project, or why a card cannot take its names. */
async function specOf(
	project: Project,
): Promise<{ spec: Spec } | { without: string }> {
	let spec: unknown;
	try {
		spec = await readSpec(project);
	} catch (error) {
		if (!(error instanceof ToolError)) throw error;
		return { without: error.message.replace(/\.$/, "") };
	}
	if (spec === undefined) return { without: "there is no afora.json yet" };
	return typeof spec === "object" && spec !== null && !Array.isArray(spec)
		? { spec: spec as Spec }
		: { without: "afora.json is not an object" };
}

/** What a reader must know of the names in a fragment, in a sentence or two. */
function noteOf(adapted: Adapted, names: ReadonlySet<string>): string {
	const { asWritten, chosen, others, adds, add, kept, fragment } = adapted;
	const named = Object.values(fragment)
		.flatMap((value) =>
			typeof value === "object" && value !== null ? Object.keys(value) : [],
		)
		.filter((name) => names.has(name));
	if (asWritten !== undefined) {
		return [
			`The names are those of the example: ${asWritten.replace(/\.$/, "")}.`,
			...(named.length > 0
				? [`Do not put it over ${named.join(", ")} of the spec.`]
				: []),
		].join(" ");
	}
	const said: string[] = [];
	if (chosen.length > 0) {
		const other = others.slice(0, 4).join(", ");
		said.push(
			`Written for ${chosen.join(" and ")}${other ? `; it could be ${other}${others.length > 4 ? "..." : ""}` : ""}.`,
		);
	}
	if (adds.length > 0) said.push(`Not in the spec yet: ${adds.join(", ")}.`);
	if (named.length > 0) {
		said.push(`With all the spec has: ${named.join(", ")}.`);
	}
	if (add) {
		const parts = Object.values(add).flatMap((value) =>
			Object.keys(value as object),
		);
		said.push(
			`\`add\` is only what to add to ${parts.join(", ")}: do not upsert it as it is.`,
		);
	}
	if (kept.length > 0) said.push(`Left as the spec has: ${kept.join(", ")}.`);
	return said.join(" ");
}

/** The cards that answer a need, with the names of the spec of the project. */
async function cardsFor(need: string, project: Project) {
	const found = await specOf(project);
	const checked =
		"spec" in found ? await validateInProject(project, found.spec) : undefined;
	const extended = checked?.extended ?? {};
	const names = new Set(
		"spec" in found ? namesInScope(found.spec, extended) : [],
	);
	const known = new Set([...names].flatMap((name) => wordsOf(name)));
	const ranked = rankCards(docsLibrary().cards(), need, known);
	if (ranked.length === 0) {
		return {
			need,
			cards: [],
			note: "No card answers this. Look in the pages for an English word of it: afora_docs({ search }).",
		};
	}
	const options = "spec" in found ? await codegenOptionsOf(project) : {};
	const plugins = catalog().recordPlugins;
	return {
		need,
		cards: ranked.map(({ item: card }) => {
			const adapted: Adapted =
				"spec" in found
					? adaptCard(card, {
							spec: found.spec,
							extended,
							plugins,
							validate: (spec) => validateSpec(spec, extended, options),
						})
					: {
							fragment: card.fragment,
							names: {},
							chosen: [],
							others: [],
							adds: [],
							kept: [],
							asWritten: found.without,
						};
			const note = noteOf(adapted, names);
			return {
				id: card.id,
				page: card.page,
				rule: card.rule,
				fragment: adapted.fragment,
				...(adapted.add ? { add: adapted.add } : {}),
				...(note ? { note } : {}),
			};
		}),
		note: "A fragment is a part of afora.json: its declarations can be upserted one by one, unless the note of the card says otherwise.",
	};
}

/** The sections of `page` that hold the lines at `at`, the one with the most first: names for `name`. */
function sectionsWith(
	page: DocPage,
	lines: readonly string[],
	at: readonly number[],
): string[] {
	const sections = sectionsOf(lines);
	const counts = new Map<string, number>();
	for (const line of at) {
		const anchor = sectionAt(sections, line)?.anchor;
		if (anchor) counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
	}
	return [...counts]
		.sort(([, a], [, b]) => b - a)
		.slice(0, 3)
		.map(([anchor]) => `${page.name}#${anchor}`);
}

export const aforaDocsTool: ToolDefinition = {
	name: "afora_docs",
	description:
		"The documentation of this afora version, read-only. `need` first: what you want to do, in a few words, gives a rule and an afora.json fragment with the names of your spec. Else `search` gives the 3 pages that match most and their sections, `name` a page or a section of it as Markdown, no argument the list of pages.",
	inputSchema: json(
		Type.Object(
			{
				need: Type.Optional(
					Type.String({
						minLength: 2,
						maxLength: 200,
						description:
							"Such as `only the owner reads it` or `limit by count`.",
					}),
				),
				name: Type.Optional(
					Type.String({
						description: "A page (`auth`) or a section (`auth#tokens`).",
					}),
				),
				search: Type.Optional(
					Type.String({
						minLength: 2,
						maxLength: 200,
						description:
							"A term to look for, case-insensitive: a word, not a sentence.",
					}),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args, project) {
		const library = docsLibrary();
		const listed = (page: DocPage) => ({
			name: page.name,
			title: page.title,
			section: page.section,
			type: page.type,
		});
		if (
			[args.need, args.name, args.search].filter((arg) => arg !== undefined)
				.length > 1
		) {
			throw new ToolError("Give one of `need`, `name` and `search`.");
		}
		if (args.need !== undefined) {
			if (
				typeof args.need !== "string" ||
				args.need.trim().length < 2 ||
				args.need.length > 200
			) {
				throw new ToolError("`need` must be 2 to 200 characters.");
			}
			return cardsFor(args.need, project);
		}
		if (args.name !== undefined) {
			const [pageName, ...anchor] =
				typeof args.name === "string" ? args.name.split("#") : [];
			// Looked up in the closed list: a name is never a path.
			const page = library.pages.find(
				(candidate) => candidate.name === pageName,
			);
			if (!page) {
				throw new ToolError(
					`${JSON.stringify(args.name)} is not a page of the documentation. Call afora_docs with no arguments for the list of pages.`,
				);
			}
			if (anchor.length > 0) {
				const markdown = library.read(page);
				const slug = slugOf(anchor.join("#"));
				const text = sectionText(markdown, slug);
				if (text === undefined) {
					const sections = sectionsOf(markdown.split("\n"));
					throw new ToolError(
						`${JSON.stringify(anchor.join("#"))} is not a section of "${page.name}". Its sections: ${sections.map((section) => section.anchor).join(", ")}.`,
					);
				}
				return textResult({
					...listed(page),
					name: `${page.name}#${slug}`,
					text,
				});
			}
			return textResult({ ...listed(page), text: library.read(page) });
		}
		if (args.search !== undefined) {
			if (
				typeof args.search !== "string" ||
				args.search.trim().length < 2 ||
				args.search.length > 200
			) {
				throw new ToolError("`search` must be a term of 2 to 200 characters.");
			}
			const term = args.search.trim().toLowerCase();
			const matching = library.pages
				.filter((page) => page.source !== NOT_SEARCHED)
				.map((page) => {
					const all = library.read(page).split("\n");
					const at = [...all.keys()].filter((index) => {
						const line = all[index] as string;
						return line.toLowerCase().includes(term) && !isCardMarker(line);
					});
					const lines = textFirst(all, at).map((index) => all[index] as string);
					const inTitle =
						page.title.toLowerCase().includes(term) || page.name.includes(term);
					return {
						page,
						all,
						at,
						lines,
						score:
							lines.length +
							(lines.length > 0 && !page.source.startsWith("packages/")
								? DOCS_FIRST
								: 0) +
							(inTitle ? 100 : 0),
					};
				})
				.filter((entry) => entry.score > 0)
				.sort(
					(a, b) =>
						Number(LAST_FOUND.has(a.page.source)) -
							Number(LAST_FOUND.has(b.page.source)) || b.score - a.score,
				);
			const found = matching.slice(0, PAGES_FOUND);
			const more = matching.slice(PAGES_FOUND).map(({ page }) => page.name);
			return {
				search: args.search,
				pages: found.map(({ page, all, at, lines }) => ({
					...listed(page),
					matches: lines.length,
					lines: lines.slice(0, LINES_FOUND).map((line) => around(line, term)),
					sections: sectionsWith(page, all, at),
				})),
				...(more.length > 0 ? { more: more.slice(0, 7) } : {}),
				...(found.length === 0
					? {
							note: "No page contains the term (the changelog is not searched). Call afora_docs with no arguments for the list.",
						}
					: {
							note: "Excerpts only. Read a section, or a page, by its name: afora_docs({ name }).",
						}),
			};
		}
		return {
			pages: library.pages.map(listed),
			note: 'Read one with afora_docs({ name }), or one section with "page#section". For one thing to do, afora_docs({ need }) is shorter. "afora-json" is the format of afora.json; "building-with-an-agent" the workflow.',
		};
	},
};
