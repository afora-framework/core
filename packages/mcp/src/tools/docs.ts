import { Type } from "typebox";
import { type DocPage, docsLibrary } from "../docs";
import { ToolError } from "../extract";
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

export const aforaDocsTool: ToolDefinition = {
	name: "afora_docs",
	description:
		"The documentation of this afora version, read-only: with no arguments the list of pages, with `name` one page as Markdown, with `search` the pages whose lines match. Read it before answering how something works, rather than from memory.",
	inputSchema: json(
		Type.Object(
			{
				name: Type.Optional(
					Type.String({
						description:
							"The name of a page, as the list gives it (afora_docs with no arguments).",
					}),
				),
				search: Type.Optional(
					Type.String({
						minLength: 2,
						maxLength: 200,
						description:
							"A term to look for, case-insensitive: the pages that contain it, best first, with the matching lines.",
					}),
				),
			},
			{ additionalProperties: false },
		),
	),
	readOnly: true,
	async handle(args) {
		const library = docsLibrary();
		const listed = (page: DocPage) => ({
			name: page.name,
			title: page.title,
			section: page.section,
			type: page.type,
		});
		if (args.name !== undefined && args.search !== undefined) {
			throw new ToolError("Give `name` or `search`, not both.");
		}
		if (args.name !== undefined) {
			// Looked up in the closed list: a name is never a path.
			const page =
				typeof args.name === "string"
					? library.pages.find((candidate) => candidate.name === args.name)
					: undefined;
			if (!page) {
				throw new ToolError(
					`${JSON.stringify(args.name)} is not a page of the documentation. Call afora_docs with no arguments for the list of pages.`,
				);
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
			const found = library.pages
				.map((page) => {
					const lines = library
						.read(page)
						.split("\n")
						.filter((line) => line.toLowerCase().includes(term));
					const inTitle =
						page.title.toLowerCase().includes(term) || page.name.includes(term);
					return { page, lines, score: lines.length + (inTitle ? 100 : 0) };
				})
				.filter((entry) => entry.score > 0)
				.sort((a, b) => b.score - a.score)
				.slice(0, 10);
			return {
				search: args.search,
				pages: found.map(({ page, lines }) => ({
					...listed(page),
					matches: lines.length,
					lines: lines.slice(0, 5).map((line) => around(line, term)),
				})),
				...(found.length === 0
					? {
							note: "No page contains the term. Call afora_docs with no arguments for the list.",
						}
					: {}),
			};
		}
		return {
			pages: library.pages.map(listed),
			note: 'Read one with afora_docs({ name }). "afora-json" is the format of afora.json; "building-with-an-agent" the workflow.',
		};
	},
};
