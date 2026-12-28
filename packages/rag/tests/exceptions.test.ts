import { describe, expect, test } from "bun:test";
import { ExceptionLayers } from "@afora/core";
import {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
} from "@afora/rag/experimental";

describe("the errors of @afora/rag", () => {
	test("EmbedderMismatch names both embedders and says to rebuild the index (#395)", () => {
		const error = new EmbedderMismatch({
			source: "store",
			details: {
				index: { embedder: "small", dimensions: 384 },
				given: { embedder: "large", dimensions: 1024 },
			},
		});
		expect(error.name).toBe("EmbedderMismatch");
		expect(error.layer).toBe(ExceptionLayers.Service);
		expect(error.message).toBe(
			'The index was built with the embedder "small" (384 dimensions), not "large" (1024 dimensions): rebuild the index.',
		);
	});

	test("InvalidVector says what is wrong with the vector (#395)", () => {
		const error = new InvalidVector({
			source: "store",
			details: { reason: "it has 2 numbers, not 3" },
		});
		expect(error.name).toBe("InvalidVector");
		expect(error.layer).toBe(ExceptionLayers.Service);
		expect(error.message).toBe("Invalid vector: it has 2 numbers, not 3");
	});

	test("InvalidRetrieval says what is wrong with the request (#395)", () => {
		const error = new InvalidRetrieval({
			source: "retriever",
			details: { reason: "the query is empty" },
		});
		expect(error.name).toBe("InvalidRetrieval");
		expect(error.layer).toBe(ExceptionLayers.Service);
		expect(error.message).toBe("Invalid retrieval: the query is empty");
	});
});
