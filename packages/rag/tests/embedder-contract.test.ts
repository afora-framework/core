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

	test("has no name, or no whole number of dimensions (#397)", async () => {
		const name = "has a name and a whole number of dimensions";
		expect(await failed({ ...fake, name: "" })).toContain(name);
		expect(await failed({ ...fake, dimensions: 1.5 })).toContain(name);
	});

	const batches = "keeps every text and its place in a batch of 40";

	test("gives one vector for a repeated text (#397)", async () => {
		const unique = broken((texts) => fake.embed([...new Set(texts)]));
		expect(await failed(unique)).toEqual([batches]);
	});

	test("cuts a batch at 16 texts (#397)", async () => {
		const cut = broken((texts) => fake.embed(texts.slice(0, 16)));
		expect(await failed(cut)).toEqual([batches]);
	});

	test("moves the parts of 8 of a batch (#397)", async () => {
		const moved = broken(async (texts) => {
			const vectors = await fake.embed(texts);
			const parts: number[][][] = [];
			for (let at = 0; at < vectors.length; at += 8) {
				parts.push(vectors.slice(at, at + 8));
			}
			return parts.reverse().flat();
		});
		expect(await failed(moved)).toEqual([batches]);
	});

	test("cuts long texts of a large batch (#397)", async () => {
		const short = broken((texts) =>
			fake.embed(
				texts.length > 16 ? texts.map((text) => text.slice(0, 200)) : texts,
			),
		);
		expect(await failed(short)).toEqual([batches]);
	});
});

describe("embedderContract fails an embedder that, told what a text is (#398)", () => {
	test("gives another length for a query (#398)", async () => {
		const short = broken(async (texts, options) => {
			const vectors = await fake.embed(texts);
			return options?.as === "query"
				? vectors.map((vector) => vector.slice(1))
				: vectors;
		});
		expect(await failed(short)).toEqual([
			"gives vectors of its dimensions for a query and for a document",
		]);
	});

	test("does not take a text for a document when `as` is left out (#398)", async () => {
		const query = broken(async (texts, options) => {
			const vectors = await fake.embed(texts);
			return (options?.as ?? "query") === "query"
				? vectors.map((vector) => [...vector].reverse())
				: vectors;
		});
		expect(await failed(query)).toEqual([
			"embeds a document when `as` is left out",
		]);
	});

	test("takes one argument, and passes (#398)", async () => {
		expect(await failed(broken((texts) => fake.embed(texts)))).toEqual([]);
	});
});
