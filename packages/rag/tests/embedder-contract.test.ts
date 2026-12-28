import { describe, expect, it, test } from "bun:test";
import type { Embedder } from "@afora/rag/experimental";
import { embedderContract, fakeEmbedder } from "@afora/rag/testing";
import { failuresOf } from "./kit-harness";

embedderContract({ describe, it, expect }, fakeEmbedder, {
	name: "fakeEmbedder (#397)",
});

const fake = fakeEmbedder({ dimensions: 64 });

/** The fake embedder with another `embed`. */
const broken = (embed: Embedder["embed"]): Embedder => ({ ...fake, embed });

const failed = (embedder: Embedder, tolerance?: number) =>
	failuresOf((runner) =>
		embedderContract(runner, () => embedder, { tolerance }),
	);

describe("embedderContract fails an embedder that (#397)", () => {
	test("passes the embedder it is built on (#397)", async () => {
		expect(await failed(fake)).toEqual([]);
	});

	test("changes the order in a batch (#397)", async () => {
		const reversed = broken(async (texts) =>
			(await fake.embed(texts)).reverse(),
		);
		expect(await failed(reversed)).toContain(
			"gives the vectors in the order of the texts",
		);
	});

	test("gives another length than its dimensions (#397)", async () => {
		const short = broken(async (texts) =>
			(await fake.embed(texts)).map((vector) => vector.slice(1)),
		);
		expect(await failed(short)).toContain(
			"gives vectors of its number of dimensions",
		);
	});

	test("mutates its input (#397)", async () => {
		const mutating = broken(async (texts) => {
			const vectors = await fake.embed(texts);
			(texts as string[]).splice(0);
			return vectors;
		});
		expect(await failed(mutating)).toEqual([
			"leaves the texts it is given as they were",
		]);
	});

	test("gives another vector for the same text (#397)", async () => {
		let calls = 0;
		const drifting = broken(async (texts) => {
			const turn = calls++;
			return (await fake.embed(texts)).map((vector) =>
				vector.map((value, at) => (at === turn % 64 ? value + 1 : value)),
			);
		});
		expect(await failed(drifting)).toContain(
			"gives the same vector for the same text",
		);
	});

	test("gives in a batch other vectors than one by one (#397)", async () => {
		const padded = broken(async (texts) =>
			(await fake.embed(texts)).map((vector) =>
				vector.map((value, at) =>
					at === 0 ? value + texts.length - 1 : value,
				),
			),
		);
		expect(await failed(padded)).toContain(
			"gives in a batch what it gives one by one",
		);
		// a tolerance of 2 is any direction
		expect(await failed(padded, 2)).not.toContain(
			"gives in a batch what it gives one by one",
		);
	});

	test("gives a vector for no text (#397)", async () => {
		const extra = broken((texts) => fake.embed(texts.length ? texts : [""]));
		expect(await failed(extra)).toEqual(["gives [] for []"]);
	});

	test("gives no finite vector for an empty string (#397)", async () => {
		const dividing = broken(async (texts) =>
			(await fake.embed(texts)).map((vector, at) =>
				texts[at] === "" ? vector.map(() => Number.NaN) : vector,
			),
		);
		expect(await failed(dividing)).toEqual([
			"gives a finite vector for an empty string",
		]);
	});
});
