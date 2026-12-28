/** A word, with the `_` and `-` that join its parts; marks are part of it. */
const WORD = /[\p{L}\p{M}\p{N}_-]+/gu;
/** Where camelCase changes part: `create|User`, `HTTP|Server`. */
const CAMEL = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
/** The combining accents of Latin, Greek and Cyrillic, not the other marks. */
const ACCENT = /[\u0300-\u036f]/g;
/**
 * What is past the first 30 marks of a run. Normalizing sorts a run of marks,
 * in time that grows with the square of its length; no text needs more.
 */
const EXCESS_MARKS = /(\p{M}{30})\p{M}+/gu;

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
	const capped = text.replace(EXCESS_MARKS, "$1").normalize("NFC");
	for (const [word] of capped.matchAll(WORD)) {
		const parts = word
			.split(/[_-]+/)
			.flatMap((piece) => piece.split(CAMEL))
			.map(fold)
			.filter(Boolean);
		if (parts.length > 1) tokens.push(parts.join(""));
		// one by one: a spread of a huge word overflows the stack
		for (const part of parts) tokens.push(part);
	}
	return tokens;
}
