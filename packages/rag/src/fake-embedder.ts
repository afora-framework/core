import type { Embedder } from "./types";

/** FNV-1a, 32 bits. */
function hashOf(token: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < token.length; index++) {
		hash = Math.imul(hash ^ token.charCodeAt(index), 0x01000193);
	}
	return hash >>> 0;
}

function vectorOf(text: string, dimensions: number): number[] {
	const vector = new Array<number>(dimensions).fill(0);
	for (const [token] of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
		const slot = hashOf(token) % dimensions;
		vector[slot] = (vector[slot] as number) + 1;
	}
	const length = Math.hypot(...vector);
	return length === 0 ? vector : vector.map((value) => value / length);
}

/** The {@link Embedder} of {@link fakeEmbedder}, which keeps what it was asked. */
export interface FakeEmbedder extends Embedder {
	/** The texts of each call of `embed`, and what they were embedded as. */
	readonly calls: {
		readonly texts: readonly string[];
		readonly as: "query" | "document";
	}[];
}

/**
 * An embedder for tests, with no model: each word of a text is hashed into one
 * of the dimensions (256 unless told otherwise), and the vector is normalized.
 * Texts that share words are close; it knows nothing of meaning.
 */
export function fakeEmbedder({
	dimensions = 256,
}: {
	readonly dimensions?: number;
} = {}): FakeEmbedder {
	if (!Number.isInteger(dimensions) || dimensions < 1) {
		throw new TypeError("fakeEmbedder: dimensions must be a positive integer");
	}
	const calls: FakeEmbedder["calls"] = [];
	return {
		name: "fake",
		dimensions,
		calls,
		async embed(texts, { as = "document" } = {}) {
			calls.push({ texts: [...texts], as });
			return texts.map((text) => vectorOf(text, dimensions));
		},
	};
}
