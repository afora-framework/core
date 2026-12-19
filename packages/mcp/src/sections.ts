/** One section of a page: a heading and what is under it, nested headings included. */
export interface Section {
	/** The anchor of its heading, as a link to it ends. */
	readonly anchor: string;
	/** 1 to 6. */
	readonly level: number;
	/** The line of the heading, from 0, and the one after its last. */
	readonly start: number;
	readonly end: number;
}

/** The anchor GitHub gives a heading (the same as `scripts/check-doc-links.ts`). */
export const slugOf = (heading: string): string =>
	heading
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.trim()
		.replace(/\s/g, "-");

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const CARD_MARKER = /^<!--\s*(?:card:.*|\/card\s*)-->\s*$/;

/** Whether a line only opens or closes a card: a comment a reader does not see. */
export const isCardMarker = (line: string): boolean => CARD_MARKER.test(line);

/**
 * The sections of a page, in order. A `#` line inside a fence is not a
 * heading, and the anchor of a repeated heading ends in `-1`, `-2`..., as on
 * GitHub.
 */
export function sectionsOf(lines: readonly string[]): Section[] {
	const found: { anchor: string; level: number; start: number }[] = [];
	const anchors = new Set<string>();
	let fence: string | undefined;
	for (const [start, line] of lines.entries()) {
		const mark = FENCE.exec(line)?.[1];
		if (fence !== undefined) {
			const closes = mark?.startsWith(fence) === true && line.trim() === mark;
			if (closes) fence = undefined;
			continue;
		}
		if (mark !== undefined) {
			fence = mark;
			continue;
		}
		const heading = HEADING.exec(line);
		if (!heading) continue;
		const base = slugOf(heading[2] as string);
		let anchor = base;
		for (let copy = 1; anchors.has(anchor); copy++) anchor = `${base}-${copy}`;
		anchors.add(anchor);
		found.push({ anchor, level: (heading[1] as string).length, start });
	}
	return found.map((section, at) => ({
		...section,
		end:
			found.slice(at + 1).find((next) => next.level <= section.level)?.start ??
			lines.length,
	}));
}

/**
 * The text of the section of `markdown` at `anchor`, without the markers of
 * its cards; `undefined` when there is none.
 */
export function sectionText(
	markdown: string,
	anchor: string,
): string | undefined {
	const lines = markdown.split("\n");
	const section = sectionsOf(lines).find((found) => found.anchor === anchor);
	if (!section) return undefined;
	const text = lines
		.slice(section.start, section.end)
		.filter((line) => !isCardMarker(line))
		.join("\n")
		.trimEnd();
	return `${text}\n`;
}

/** The innermost section a line is in, the title of the page aside. */
export const sectionAt = (
	sections: readonly Section[],
	line: number,
): Section | undefined =>
	sections.findLast(
		(section) =>
			section.level > 1 && section.start <= line && line < section.end,
	);
