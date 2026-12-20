/**
 * The `contract` context (--context contract, #467): the agent compiles the
 * route table of the brief with afora_from_contract and writes the draft.
 */

/** The route table of a brief, as an agent copies it; the whole text when it has none. */
export function tableOf(brief: string): string {
	const rows = brief.split("\n").filter((line) => line.startsWith("|"));
	return rows.length > 0 ? rows.join("\n") : brief;
}

/** The arguments of the afora_spec_upsert that writes a draft, its open questions answered with `answers`, else their first option. */
export function upsertOfDraft(
	result: string,
	answers: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
	const { draft, questions = [] } = JSON.parse(result) as {
		draft: string;
		questions?: { id: string; default?: string }[];
	};
	const open = questions
		.filter((question) => question.default === undefined)
		.map(({ id }) => [id, answers[id] ?? "a"] as const);
	return {
		draft,
		...(open.length > 0 ? { answers: Object.fromEntries(open) } : {}),
		generate: true,
	};
}
