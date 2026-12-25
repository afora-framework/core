import type { RangeCondition } from "./conditions";

/** The letters that hold no accent to take off, by the plain ones they stand for. */
const PLAIN: Readonly<Record<string, string>> = {
	ß: "ss",
	ø: "o",
	ł: "l",
	đ: "d",
	æ: "ae",
	œ: "oe",
	ı: "i",
	ς: "σ",
};

/**
 * `text` as a search compares it: lower case, without the accents of the
 * Latin, Greek and Cyrillic letters (`"São João"` is `"sao joao"`), the same on
 * every store since no database computes it. Every other mark stays, as it
 * tells letters apart (`"が"` is not `"か"`), and so do digits, spaces and
 * signs. A provider that keeps it beside a value (`RepositoryContext.text`)
 * writes what this gives.
 *
 * @experimental
 */
export const foldText = (text: string): string =>
	text
		.normalize("NFD")
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[ßøłđæœıς]/g, (letter) => PLAIN[letter] as string)
		.normalize("NFC");

/**
 * The texts that start with `prefix`, as a range by code point: from it to the
 * first text after all of them, which has its last character raised. It has no
 * upper end when no character can be.
 *
 * @experimental
 */
export function prefixRangeOf(prefix: string): RangeCondition {
	const lower = { value: prefix, inclusive: true };
	const points = Array.from(prefix, (one) => one.codePointAt(0) as number);
	while (points.length > 0) {
		const last = points.pop() as number;
		if (last === 0x10ffff) continue;
		// No text holds a surrogate by itself.
		points.push(last === 0xd7ff ? 0xe000 : last + 1);
		const upper = { value: String.fromCodePoint(...points), inclusive: false };
		return { kind: "range", lower, upper };
	}
	return { kind: "range", lower };
}
