import type { HttpContract } from "./types";

/**
 * What was told of a contract. Each piece the reader made (a token, a status,
 * a key, a note) is marked by the rule that names it in an assumption, in a
 * question or in `left`. What is unmarked at the end goes to `left`, so a rule
 * that forgets a piece tells it instead of dropping it.
 */
export class Account {
	private readonly told = new Set<object>();

	tell(...pieces: readonly (object | undefined)[]): void {
		for (const piece of pieces) if (piece) this.told.add(piece);
	}

	has(piece: object): boolean {
		return this.told.has(piece);
	}
}

/** The pieces of one route that decide who it serves and when it refuses. */
export const guardsOf = (
	route: HttpContract["routes"][number],
): readonly { readonly piece: object; readonly text: string }[] => [
	{
		piece: route.token,
		text: route.token.kind === "other" ? route.token.word : route.token.kind,
	},
	...route.errors.map((piece) => ({
		piece,
		text: `${piece.status} ${piece.text}`.trim(),
	})),
	...route.notes.map((piece) => ({ piece, text: piece.text })),
];
