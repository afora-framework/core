/**
 * The counting and the decision rule of `bun run bench:rag` (#401), on made-up
 * ranks: no model and no page is read.
 */
import { describe, expect, test } from "bun:test";
import {
	decide,
	type Outcome,
	pagesOfRanking,
	scoresOf,
} from "../../../bench/rag/rule";

/** 20 paraphrases then 20 exact: `hit` says which of them rank 1. */
const outcomes = (hit: (at: number) => boolean): Outcome[] =>
	Array.from({ length: 40 }, (_, at) => ({
		id: `q${at}`,
		kind: at < 20 ? "paraphrase" : "exact",
		rank: hit(at) ? 1 : undefined,
	}));

describe("bench:rag", () => {
	test("duplicates of a page collapse, ten pages at most (#401)", () => {
		expect(pagesOfRanking(["a", "a", "b", "a", "c"])).toEqual(["a", "b", "c"]);
		expect(
			pagesOfRanking(Array.from({ length: 30 }, (_, at) => `p${at}`)),
		).toHaveLength(10);
	});

	test("hit@1, hit@5 and MRR, total and of one kind (#401)", () => {
		const found: Outcome[] = [
			{ id: "a", kind: "exact", rank: 1 },
			{ id: "b", kind: "exact", rank: 4 },
			{ id: "c", kind: "paraphrase", rank: 8 },
			{ id: "d", kind: "paraphrase", rank: undefined },
		];
		expect(scoresOf(found)).toEqual({
			questions: 4,
			hit1: 1,
			hit5: 2,
			mrr: (1 + 1 / 4 + 1 / 8) / 4,
		});
		expect(scoresOf(found, "paraphrase")).toEqual({
			questions: 2,
			hit1: 0,
			hit5: 0,
			mrr: 1 / 16,
		});
	});

	test("hybrid with 4 more hits at 5 than the better baseline (#401)", () => {
		const docs = outcomes(() => false);
		const lexical = outcomes((at) => at >= 20);
		const four = outcomes((at) => at >= 20 || at < 4);
		const three = outcomes((at) => at >= 20 || at < 3);
		expect(decide({ docs, lexical, hybrid: four }).mode).toBe("hybrid");
		expect(decide({ docs, lexical, hybrid: three }).mode).toBe("lexical");
		// the baseline is the better of the two, whichever it is
		expect(decide({ docs: lexical, lexical: docs, hybrid: three })).toEqual({
			mode: "lexical",
			baseline: "docs",
			gain: 3,
			exactLost: [],
		});
	});

	test("no more than one exact question the baseline hits is lost (#401)", () => {
		const docs = outcomes(() => false);
		const lexical = outcomes((at) => at >= 20);
		const one = outcomes((at) => at !== 20);
		// two lost, two exact others do not make up for them
		const two = outcomes((at) => at !== 20 && at !== 21);
		expect(decide({ docs, lexical, hybrid: one }).mode).toBe("hybrid");
		const lost = decide({ docs, lexical, hybrid: two });
		expect(lost.mode).toBe("lexical");
		expect(lost.exactLost).toEqual(["q20", "q21"]);
	});
});
