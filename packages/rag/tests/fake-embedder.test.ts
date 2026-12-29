import { describe, expect, test } from "bun:test";
import { fakeEmbedder } from "@afora/rag/testing";

const dot = (a: readonly number[], b: readonly number[]) =>
	a.reduce((sum, value, index) => sum + value * (b[index] as number), 0);

async function embedOne(text: string): Promise<number[]> {
	const [vector] = await fakeEmbedder().embed([text]);
	return vector as number[];
}

describe("fakeEmbedder", () => {
	test("has a name and the dimensions it was given (#395)", async () => {
		const embedder = fakeEmbedder({ dimensions: 16 });
		expect(embedder.name).toBe("fake");
		expect(embedder.dimensions).toBe(16);
		const [vector] = await embedder.embed(["a password"]);
		expect(vector).toHaveLength(16);
		expect(fakeEmbedder().dimensions).toBe(256);
	});

	test("is deterministic (#395)", async () => {
		expect(await embedOne("keep a password")).toEqual(
			await embedOne("keep a password"),
		);
	});

	test("gives vectors of length 1 (#395)", async () => {
		const vector = await embedOne("keep a password out of the logs");
		expect(dot(vector, vector)).toBeCloseTo(1, 10);
	});

	test("gives a zero vector for a text with no words (#395)", async () => {
		expect((await embedOne(" -- ")).every((value) => value === 0)).toBe(true);
	});

	test("keeps the order of the texts (#395)", async () => {
		const texts = ["first text", "second one", "third"];
		const all = await fakeEmbedder().embed(texts);
		expect(all).toHaveLength(3);
		for (const [index, text] of texts.entries()) {
			expect(all[index]).toEqual(await embedOne(text));
		}
	});

	test("gives [] for [] (#395)", async () => {
		expect(await fakeEmbedder().embed([])).toEqual([]);
	});

	test("puts texts that share words closer than texts that share none (#395)", async () => {
		const query = await embedOne("hide the password");
		const shared = await embedOne("Password, stored hashed");
		const unrelated = await embedOne("invoice totals by month");
		expect(dot(query, shared)).toBeGreaterThan(dot(query, unrelated));
	});

	test("refuses dimensions that are not a positive integer (#395)", () => {
		for (const dimensions of [0, -1, 1.5, Number.NaN, Infinity]) {
			expect(() => fakeEmbedder({ dimensions })).toThrow(TypeError);
		}
	});
});

describe("fakeEmbedder, what a text is embedded as (#398)", () => {
	test("records it, a document when left out, and gives the same vector (#398)", async () => {
		const fake = fakeEmbedder({ dimensions: 16 });
		const [plain] = await fake.embed(["a password"]);
		const [asked] = await fake.embed(["a password"], { as: "query" });
		const [kept] = await fake.embed(["a password"], { as: "document" });
		expect(asked).toEqual(plain as number[]);
		expect(kept).toEqual(plain as number[]);
		expect(fake.calls).toEqual(
			(["document", "query", "document"] as const).map((as) => ({
				texts: ["a password"],
				as,
			})),
		);
	});
});
