/** What the embedder asks of the model, with a fake of Transformers.js. */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { localEmbedder } from "@afora/embed-local";
import {
	fakeHub,
	REVISION,
	removeTemporaryFolders,
	temporaryFolder,
} from "./hub";

const batches: string[][] = [];
const loads: unknown[][] = [];

// the model job has the real package: it must not meet this one
const real = process.env.AFORA_EMBED_MODEL_DIR !== undefined;
if (!real) {
	mock.module("@huggingface/transformers", () => ({
		pipeline: async (...args: unknown[]) => {
			loads.push(args);
			return async (texts: string[]) => {
				batches.push([...texts]);
				return { tolist: () => texts.map((text) => [text.length, 0, 0, 0]) };
			};
		},
	}));
}

afterAll(removeTemporaryFolders);

const downloaded = async (model: string) => {
	const hub = fakeHub();
	const cacheDir = temporaryFolder();
	const embedder = localEmbedder({ model, revision: REVISION, cacheDir });
	await embedder.download();
	hub.restore();
	return embedder;
};

describe.skipIf(real)("localEmbedder, with a model (#398)", () => {
	test("runs one text at a time, in order, and loads the model once (#398)", async () => {
		const embedder = await downloaded("acme/tiny");
		const texts = Array.from({ length: 70 }, (_, at) => "a".repeat(at + 1));
		const [first, second] = await Promise.all([
			embedder.embed(texts),
			embedder.embed(["b"]),
		]);
		expect(first.map(([length]) => length)).toEqual(
			texts.map((text) => text.length),
		);
		expect(second).toEqual([[1, 0, 0, 0]]);
		expect(batches.every((batch) => batch.length === 1)).toBe(true);
		expect(batches).toHaveLength(71);
		expect(loads).toHaveLength(1);
		expect(loads[0]?.[2]).toMatchObject({
			dtype: "q8",
			local_files_only: true,
		});
	});

	test('puts "query: " before a text for an E5 model, and nothing for another (#398)', async () => {
		batches.length = 0;
		await (await downloaded("acme/tiny-e5-small")).embed(["x"]);
		await (await downloaded("acme/other")).embed(["x"]);
		expect(batches).toEqual([["query: x"], ["x"]]);
	});

	test("downloads on the first use when offline is false (#398)", async () => {
		const hub = fakeHub();
		const embedder = localEmbedder({
			model: "acme/tiny",
			revision: REVISION,
			cacheDir: temporaryFolder(),
			offline: false,
		});
		expect(await embedder.embed(["ab"])).toEqual([[2, 0, 0, 0]]);
		expect(hub.asked.length).toBeGreaterThan(0);
		hub.restore();
	});
});
