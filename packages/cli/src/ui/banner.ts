/**
 * The banner of `afora`: the symbol on the left and, centered on it, the
 * word in the brand gradient, the line and the version. Below 60 columns
 * the word goes under the symbol. Its sunrise: the symbol rises from the
 * horizon (0 to 340 ms), the word fades in (300 to 460 ms), then the line
 * and the version (440 to 580 ms).
 */
import { LINE } from "../i18n";
import { LOGO_HEIGHT, LOGO_WIDTH, logoLines, sunriseLines } from "./logo";
import { mix, type Paint, pad, type Rgb, width } from "./theme";

/** "afora" in the standard figlet face, with its smushing: 27 columns. */
const WORD = [
	"        __                 ",
	"  __ _ / _| ___  _ __ __ _ ",
	" / _` | |_ / _ \\| '__/ _` |",
	"| (_| |  _| (_) | | | (_| |",
	" \\__,_|_|  \\___/|_|  \\__,_|",
];
const WORD_WIDTH = 27;

/** The phases of the sunrise, in ms. */
const PHASE = {
	logo: [0, 340],
	word: [300, 460],
	tail: [440, 580],
} as const;

/** How long the banner moves. */
export const BANNER_MS = PHASE.tail[1];

/** Below this many columns the word goes under the symbol. */
export const NARROW = 60;

/** Columns between the symbol and the word. */
const GUTTER = 4;

const phase = (ms: number, [from, to]: readonly [number, number]) =>
	Math.min(1, Math.max(0, (ms - from) / (to - from)));

/** What the banner shows. */
export interface BannerOptions {
	/** The version, without its `v`. */
	readonly version?: string;
	/** The width of the terminal: under 60 the narrow form. 80 by default. */
	readonly columns?: number;
	/** The moment of the sunrise, in ms; the last frame when left out. */
	readonly ms?: number;
}

/** The banner, one string per line, indented by two columns; at color level 0, the word alone. */
export function bannerLines(
	paint: Paint,
	options: BannerOptions = {},
): string[] {
	const ms = options.ms ?? Number.POSITIVE_INFINITY;
	const version = options.version ? `v${options.version}` : "";
	if (paint.level === 0) {
		return ["", ...WORD, "", LINE, ...(version ? [version] : [])].map((line) =>
			line === "" ? line : `  ${line}`.trimEnd(),
		);
	}
	const { paper } = paint.palette;
	/** A color at `a` of its strength over the paper; blank before it starts. */
	const fade = (color: Rgb, text: string, a: number) =>
		a <= 0 ? " ".repeat(width(text)) : paint.rgb(mix([paper, color], a), text);
	const wordAt = (a: number) =>
		WORD.map((row) =>
			a <= 0
				? " ".repeat(WORD_WIDTH)
				: [...row]
						.map((char, i) =>
							char === " "
								? char
								: paint.rgb(
										mix([paper, mix(paint.brand, i / (WORD_WIDTH - 1))], a),
										char,
									),
						)
						.join(""),
		);
	const t = phase(ms, PHASE.logo);
	const symbol = (
		t >= 1 ? logoLines(paint) : sunriseLines(paint, t * PHASE.logo[1])
	).map((line) => pad(line, LOGO_WIDTH));
	const tail = phase(ms, PHASE.tail);
	const right = [
		...wordAt(phase(ms, PHASE.word)),
		"",
		fade(paint.palette.muted, LINE, tail),
		...(version ? [fade(paint.palette.faint, version, tail)] : []),
	];
	const indent = (line: string) => (line === "" ? line : `  ${line}`);
	if ((options.columns ?? 80) < NARROW) {
		return ["", ...symbol, "", ...right].map(indent);
	}
	const top = Math.floor((LOGO_HEIGHT - right.length) / 2);
	return [
		"",
		...symbol.map((line, i) => {
			const next = right[i - top];
			return next ? `${line}${" ".repeat(GUTTER)}${next}` : line;
		}),
	].map(indent);
}
