/**
 * The real model. It runs when `AFORA_EMBED_MODEL_DIR` names the cache that
 * holds it (the model job of the CI); it never downloads.
 */
import { describe, expect, it } from "bun:test";
import { localEmbedder } from "@afora/embed-local";
import { embedderContract } from "@afora/rag/testing";

const cacheDir = process.env.AFORA_EMBED_MODEL_DIR;

if (cacheDir === undefined) {
	describe.skip("localEmbedder with the real model (#398)", () => {
		it("needs AFORA_EMBED_MODEL_DIR", () => {});
	});
} else {
	const embedder = localEmbedder({ cacheDir });

	embedderContract({ describe, it, expect }, () => embedder, {
		name: "localEmbedder, the real model (#398)",
	});

	describe("localEmbedder with the real model (#398)", () => {
		it("finds by meaning, across languages, with no network (#398)", async () => {
			const original = globalThis.fetch;
			globalThis.fetch = (async () => {
				throw new Error("the network was asked");
			}) as unknown as typeof fetch;
			try {
				const model = localEmbedder({ cacheDir });
				const [query] = await model.embed(
					["como guardar a senha de um usuário"],
					{ as: "query" },
				);
				const others = await model.embed([
					"A password is stored hashed and never logged.",
					"The invoices of a month are added into one total.",
				]);
				const closeness = others.map((vector) =>
					vector.reduce(
						(sum, value, at) => sum + value * (query?.[at] ?? 0),
						0,
					),
				);
				expect(closeness[0]).toBeGreaterThan(closeness[1] as number);
			} finally {
				globalThis.fetch = original;
			}
		});
	});
}
