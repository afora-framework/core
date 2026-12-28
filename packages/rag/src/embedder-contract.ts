import type { ContractRunner } from "@afora/core/testing";
import { ensure } from "./kit";
import type { Embedder } from "./types";

/** What {@link embedderContract} takes besides the runner and the embedder. */
export interface EmbedderContractOptions {
	/** Names the suite: `embedder contract (<name>)`. */
	readonly name?: string;
	/**
	 * How far apart, as cosine distance, two vectors of one text may be.
	 * 0.001 by default: a model need not give the same numbers twice.
	 */
	readonly tolerance?: number;
}

const TEXTS = [
	"a password kept hashed",
	"the total of the invoices by month",
	"sunrise over a northern sea",
];

const WORDS = (
	"anchor bridge candle desert engine forest garden harbor island jacket " +
	"kettle ladder marble needle orchard pencil quarry river saddle tunnel " +
	"umbrella valley window yarn zipper acorn barrel copper drum ember " +
	"falcon glacier hammer ivory jasmine kite lantern meadow nickel ocean"
).split(" ");

// 40 texts, two of them long, and one of them twice
const BATCH = WORDS.map((word, at) =>
	at % 20 === 19
		? `${"a long text that goes on and on ".repeat(40)}${word}`
		: `${word} ${word}`,
).concat(`${WORDS[0]} ${WORDS[0]}`);

/** 1 minus the cosine; 0 for two zero vectors, 1 when only one is zero. */
function distance(a: readonly number[], b: readonly number[]): number {
	const dot = a.reduce((sum, value, at) => sum + value * (b[at] ?? 0), 0);
	const lengths = Math.sqrt(
		a.reduce((sum, value) => sum + value * value, 0) *
			b.reduce((sum, value) => sum + value * value, 0),
	);
	if (lengths > 0) return 1 - dot / lengths;
	return [...a, ...b].every((value) => value === 0) ? 0 : 1;
}

/**
 * Checks that an embedder keeps the `Embedder` port. A case added later is a
 * minor change.
 */
export function embedderContract(
	{ describe, it, expect }: ContractRunner,
	makeEmbedder: () => Embedder | Promise<Embedder>,
	{ name, tolerance = 1e-3 }: EmbedderContractOptions = {},
): void {
	/** The vectors of the texts, one for each, from a copy of them. */
	const embed = async (
		embedder: Embedder,
		texts: readonly string[],
	): Promise<number[][]> => {
		const vectors = await embedder.embed([...texts]);
		ensure(
			vectors.length === texts.length,
			`\`embed\` of ${texts.length} texts gave ${vectors.length} vectors.`,
		);
		return vectors;
	};
	const one = async (embedder: Embedder, text: string): Promise<number[]> =>
		(await embed(embedder, [text]))[0] as number[];
	const oneByOne = async (embedder: Embedder): Promise<number[][]> => {
		const vectors: number[][] = [];
		for (const text of TEXTS) vectors.push(await one(embedder, text));
		return vectors;
	};
	const checkShape = (embedder: Embedder, vector: readonly number[]) => {
		ensure(
			vector.length === embedder.dimensions,
			`A vector has ${vector.length} numbers, \`dimensions\` says ${embedder.dimensions}.`,
		);
		ensure(
			vector.every((value) => Number.isFinite(value)),
			"A vector has a number that is not finite.",
		);
	};

	describe(`embedder contract${name ? ` (${name})` : ""}`, () => {
		it("has a name and a whole number of dimensions", async () => {
			const { name: model, dimensions } = await makeEmbedder();
			ensure(
				typeof model === "string" && model !== "",
				"`name` is the id of the model, and is not empty.",
			);
			ensure(
				Number.isInteger(dimensions) && dimensions > 0,
				"`dimensions` is a positive integer.",
			);
		});

		it("gives vectors of its number of dimensions", async () => {
			const embedder = await makeEmbedder();
			for (const vector of await embed(embedder, TEXTS)) {
				checkShape(embedder, vector);
			}
		});

		it("gives vectors of its dimensions for a query and for a document", async () => {
			const embedder = await makeEmbedder();
			for (const as of ["query", "document"] as const) {
				const vectors = await embedder.embed([...TEXTS], { as });
				ensure(
					vectors.length === TEXTS.length,
					`\`embed\` as a ${as} gave ${vectors.length} vectors for ${TEXTS.length} texts.`,
				);
				for (const vector of vectors) checkShape(embedder, vector);
			}
		});

		it("embeds a document when `as` is left out", async () => {
			const embedder = await makeEmbedder();
			const left = await embed(embedder, TEXTS);
			const given = await embedder.embed([...TEXTS], { as: "document" });
			left.forEach((vector, at) => {
				ensure(
					distance(vector, given[at] ?? []) <= tolerance,
					`The text at ${at} has another vector with \`as: "document"\` than without \`as\`.`,
				);
			});
		});

		it("gives [] for []", async () => {
			const embedder = await makeEmbedder();
			expect(await embedder.embed([])).toEqual([]);
		});

		it("gives the same vector for the same text", async () => {
			const embedder = await makeEmbedder();
			const text = TEXTS[0] as string;
			const first = await one(embedder, text);
			const second = await one(embedder, text);
			ensure(
				distance(first, second) <= tolerance,
				"The same text must give the same vector.",
			);
		});

		it("gives the vectors in the order of the texts", async () => {
			const embedder = await makeEmbedder();
			const singles = await oneByOne(embedder);
			const batch = await embed(embedder, TEXTS);
			batch.forEach((vector, at) => {
				const own = distance(vector, singles[at] as number[]);
				ensure(
					singles.every(
						(other, index) => index === at || own < distance(vector, other),
					),
					`The vector at ${at} of a batch is not the one of the text at ${at}.`,
				);
			});
		});

		it("gives in a batch what it gives one by one", async () => {
			const embedder = await makeEmbedder();
			const singles = await oneByOne(embedder);
			const batch = await embed(embedder, TEXTS);
			batch.forEach((vector, at) => {
				ensure(
					distance(vector, singles[at] as number[]) <= tolerance,
					`The text at ${at} has another vector in a batch.`,
				);
			});
		});

		it("keeps every text and its place in a batch of 40", async () => {
			const embedder = await makeEmbedder();
			const batch = await embed(embedder, BATCH);
			for (const [at, text] of BATCH.entries()) {
				ensure(
					distance(batch[at] as number[], await one(embedder, text)) <=
						tolerance,
					`The text at ${at} of a batch of ${BATCH.length} has not its own vector.`,
				);
			}
		});

		it("gives a finite vector for an empty string", async () => {
			const embedder = await makeEmbedder();
			checkShape(embedder, await one(embedder, ""));
		});

		it("leaves the texts it is given as they were", async () => {
			const embedder = await makeEmbedder();
			const texts = [...TEXTS];
			await embedder.embed(texts);
			expect(texts).toEqual(TEXTS);
		});
	});
}
