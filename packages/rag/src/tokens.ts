/** A word, with the `_` and `-` that join its parts; marks are part of it. */
const WORD = /[\p{L}\p{M}\p{N}_-]+/gu;
/** Where camelCase changes part: `create|User`, `HTTP|Server`. */
const CAMEL = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
/** The combining accents of Latin, Greek and Cyrillic, not the other marks. */
const ACCENT = /[\u0300-\u036f]/g;

const fold = (part: string) =>
	part.toLowerCase().normalize("NFD").replace(ACCENT, "").normalize("NFC");

/**
 * The words of a text, lower case and without accents. A word of several parts
 * (camelCase, `snake_case`, `kebab-case`) gives the whole, its parts joined,
 * and then each part, so the ways of writing a name find one another.
 *
 * @internal
 */
export function tokenize(text: string): string[] {
	const tokens: string[] = [];
	for (const [word] of text.normalize("NFC").matchAll(WORD)) {
		const parts = word
			.split(/[_-]+/)
			.flatMap((piece) => piece.split(CAMEL))
			.map(fold)
			.filter(Boolean);
		if (parts.length > 1) tokens.push(parts.join(""));
		tokens.push(...parts);
	}
	return tokens;
}
