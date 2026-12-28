/**
 * How `bun run bench:rag` counts, and the rule that sets the default of
 * `afora_search` (#401). Written and committed before the first run of the
 * questions; `bench/rag/README.md` says it in words.
 */

export interface Outcome {
	readonly id: string;
	readonly kind: "paraphrase" | "exact";
	/** Of the first expected page among the pages ranked, from 1. */
	readonly rank: number | undefined;
}

/** How deep a ranking of pages is read. */
export const DEPTH = 10;
/** Hits at 5 the hybrid needs above the better baseline: 10 points of 40. */
const GAIN = 4;
/** Exact questions, hit at 5 by the baseline, that the hybrid may miss. */
const EXACT_LOST = 1;

/** The pages of a ranking of chunks or pages: each once, `DEPTH` at most. */
export function pagesOfRanking(pages: readonly string[]): string[] {
	return [...new Set(pages)].slice(0, DEPTH);
}

const hitAt = (rank: number | undefined, depth: number): boolean =>
	rank !== undefined && rank <= depth;

export function scoresOf(outcomes: readonly Outcome[], kind?: Outcome["kind"]) {
	const of = outcomes.filter((outcome) => !kind || outcome.kind === kind);
	return {
		questions: of.length,
		hit1: of.filter(({ rank }) => hitAt(rank, 1)).length,
		hit5: of.filter(({ rank }) => hitAt(rank, 5)).length,
		mrr:
			of.reduce((sum, { rank }) => sum + (rank ? 1 / rank : 0), 0) / of.length,
	};
}

/**
 * `hybrid` when it has at least 4 more hits at 5 than the better of the two
 * baselines (more hits at 5; on a tie, `lexical`, which is what `afora_search`
 * does without an embedder), and misses at 5 no more than 1 question of kind
 * `exact` that this baseline hits. Else `lexical`.
 */
export function decide({
	docs,
	lexical,
	hybrid,
}: {
	readonly docs: readonly Outcome[];
	readonly lexical: readonly Outcome[];
	readonly hybrid: readonly Outcome[];
}) {
	const baseline =
		scoresOf(docs).hit5 > scoresOf(lexical).hit5 ? "docs" : "lexical";
	const base = baseline === "docs" ? docs : lexical;
	const gain = scoresOf(hybrid).hit5 - scoresOf(base).hit5;
	const found = new Map(hybrid.map(({ id, rank }) => [id, rank]));
	const exactLost = base
		.filter(
			({ id, kind, rank }) =>
				kind === "exact" && hitAt(rank, 5) && !hitAt(found.get(id), 5),
		)
		.map(({ id }) => id);
	const mode: "hybrid" | "lexical" =
		gain >= GAIN && exactLost.length <= EXACT_LOST ? "hybrid" : "lexical";
	return { mode, baseline, gain, exactLost };
}
