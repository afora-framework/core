/**
 * The colors of afora in a terminal, without a library: a painter for 16,
 * 256 and true colors (or none), the palette of `docs/brand.md` for a dark
 * and a light terminal, the brand gradient, a rounded box and the width of
 * text on screen. Pure strings: the colored output needs no React, and the
 * screens of the interactive terminal use the same painter.
 */

/** 0 no color, 1 the 16 basic colors, 2 256 colors, 3 true color. */
export type ColorLevel = 0 | 1 | 2 | 3;

/** A color: red, green, blue, 0 to 255. */
export type Rgb = readonly [number, number, number];

/** The palette a terminal is drawn for: its background is dark or light. */
export type Theme = "dark" | "light";

/** What each color says. */
export type Role =
	/** Primary text. */
	| "ink"
	/** The accent: commands, suggestions, chosen values. */
	| "amber"
	/** Issue codes. */
	| "coral"
	/** Problems (afora draws no red). */
	| "orange"
	/** Success. */
	| "sage"
	/** Hints, and the `?` of a question. */
	| "teal"
	/** Secondary text: arguments, details, timings. */
	| "muted"
	/** Structure: tree guides, box edges, empty cells of a bar. */
	| "faint"
	/** The background the fades start from. */
	| "paper";

const hex = (text: string): Rgb => [
	Number.parseInt(text.slice(1, 3), 16),
	Number.parseInt(text.slice(3, 5), 16),
	Number.parseInt(text.slice(5, 7), 16),
];

/**
 * The palette of `docs/brand.md`, by theme. Muted and faint are not in the
 * brand: they are greys between the ink and the paper of each theme.
 */
export const PALETTES: Readonly<Record<Theme, Readonly<Record<Role, Rgb>>>> = {
	dark: {
		ink: hex("#F1EFE8"),
		amber: hex("#FFD68A"),
		coral: hex("#F5965F"),
		orange: hex("#FF6B3D"),
		sage: hex("#6FA580"),
		teal: hex("#3E8481"),
		muted: hex("#8F8C83"),
		faint: hex("#585651"),
		paper: hex("#131512"),
	},
	light: {
		ink: hex("#131512"),
		amber: hex("#F0B44C"),
		coral: hex("#EE8B4E"),
		orange: hex("#E4572E"),
		sage: hex("#4E7C5B"),
		teal: hex("#21504F"),
		muted: hex("#6E6B62"),
		faint: hex("#B2AEA3"),
		paper: hex("#F4F1EA"),
	},
};

/** The basic color of each role, for 16 colors: no red, as in the brand. */
const BASIC: Readonly<Record<Role, number>> = {
	ink: 39,
	amber: 93,
	coral: 33,
	orange: 33,
	sage: 32,
	teal: 36,
	muted: 90,
	faint: 90,
	paper: 39,
};

/** The basic colors a color may fall to at 16 colors, red left out. */
const BASIC_RGB: readonly (readonly [number, Rgb])[] = [
	[32, [0, 205, 0]],
	[33, [205, 205, 0]],
	[34, [0, 0, 238]],
	[35, [205, 0, 205]],
	[36, [0, 205, 205]],
	[37, [229, 229, 229]],
	[90, [127, 127, 127]],
	[92, [0, 255, 0]],
	[93, [255, 255, 0]],
	[94, [92, 92, 255]],
	[95, [255, 0, 255]],
	[96, [0, 255, 255]],
	[97, [255, 255, 255]],
];

const ESC = "\x1b[";

/** The SGR code of a foreground color at `level` (1 to 3). */
function codeOf(color: Rgb, level: ColorLevel): string {
	const [r, g, b] = color;
	if (level === 3) return `38;2;${r};${g};${b}`;
	if (level === 2) {
		const to6 = (value: number) => Math.round((value / 255) * 5);
		return `38;5;${16 + 36 * to6(r) + 6 * to6(g) + to6(b)}`;
	}
	let best = 39;
	let distance = Number.POSITIVE_INFINITY;
	for (const [code, [x, y, z]] of BASIC_RGB) {
		const d = (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2;
		if (d < distance) {
			distance = d;
			best = code;
		}
	}
	return String(best);
}

/** The color at `t` (0 to 1) along `stops`. */
export function mix(stops: readonly Rgb[], t: number): Rgb {
	if (stops.length === 1) return stops[0] as Rgb;
	const at = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
	const i = Math.min(Math.floor(at), stops.length - 2);
	const f = at - i;
	const a = stops[i] as Rgb;
	const b = stops[i + 1] as Rgb;
	return [
		Math.round(a[0] + (b[0] - a[0]) * f),
		Math.round(a[1] + (b[1] - a[1]) * f),
		Math.round(a[2] + (b[2] - a[2]) * f),
	];
}

/** What paints text at one color level; at level 0 every function gives the text back. */
export interface Paint {
	readonly level: ColorLevel;
	readonly theme: Theme;
	/** The colors of the theme. */
	readonly palette: Readonly<Record<Role, Rgb>>;
	/** Sage → amber → orange: only for the word of the banner, the spinner, the pointer and the bar. */
	readonly brand: readonly Rgb[];
	/** Text in the color of a role. */
	role(role: Role, text: string): string;
	/** Text in a color (at 16 colors, the nearest basic one that is not red). */
	rgb(color: Rgb, text: string): string;
	bold(text: string): string;
	/** Text along the brand gradient, one color per character. */
	gradient(text: string, stops?: readonly Rgb[]): string;
}

/** A painter at a color level, for a dark (default) or a light terminal. */
export function painter(level: ColorLevel, theme: Theme = "dark"): Paint {
	const palette = PALETTES[theme];
	const brand = [palette.sage, palette.amber, palette.orange];
	const rgb = (color: Rgb, text: string) =>
		level === 0 || text === ""
			? text
			: `${ESC}${codeOf(color, level)}m${text}${ESC}39m`;
	return {
		level,
		theme,
		palette,
		brand,
		role: (role, text) =>
			level === 0 || text === ""
				? text
				: level === 1
					? `${ESC}${BASIC[role]}m${text}${ESC}39m`
					: rgb(palette[role], text),
		rgb,
		bold: (text) =>
			level === 0 || text === "" ? text : `${ESC}1m${text}${ESC}22m`,
		gradient: (text, stops = brand) => {
			if (level === 0) return text;
			const chars = [...text];
			const span = Math.max(1, chars.length - 1);
			return chars
				.map((char, i) =>
					char === " " ? char : rgb(mix(stops, i / span), char),
				)
				.join("");
		},
	};
}

/**
 * The CSI sequences afora writes (colors, cursor moves). A linear scan: a
 * character class and one final letter, nothing that backtracks.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that starts an ANSI sequence
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** The text without its colors and cursor moves. */
export const strip = (text: string): string => text.replace(ANSI, "");

/**
 * `text` safe to print in a terminal: every control character (C0, DEL,
 * C1, so ESC and the CSI and OSC introducers) shown as a visible `\xNN`,
 * so a name from a spec cannot move the cursor, retitle the window or
 * write a link. `keep` lists the ones left as they are (a newline, a tab).
 */
export function safeText(text: string, keep = ""): string {
	let out = "";
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
		out +=
			control && !keep.includes(char)
				? `\\x${code.toString(16).padStart(2, "0")}`
				: char;
	}
	return out;
}

/** What shows nothing or turns the text around, and is in no line `afora` makes: DEL, C1, zero-width, separators and direction. */
const HIDDEN = /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** `text` with each hidden character as its `\uXXXX`, the same value in JSON. */
export const withoutHidden = (text: string): string =>
	text.replace(
		HIDDEN,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);

/** Code points that take no column: combining marks, joiners, variation selectors. */
const ZERO: readonly (readonly [number, number])[] = [
	[0x0300, 0x036f],
	[0x0483, 0x0489],
	[0x0591, 0x05bd],
	[0x0610, 0x061a],
	[0x064b, 0x065f],
	[0x0e31, 0x0e31],
	[0x0e34, 0x0e3a],
	[0x1ab0, 0x1aff],
	[0x1dc0, 0x1dff],
	[0x200b, 0x200f],
	[0x20d0, 0x20ff],
	[0xfe00, 0xfe0f],
	[0xfe20, 0xfe2f],
	[0xe0100, 0xe01ef],
];

/** Code points two columns wide: East Asian wide and fullwidth, and emoji. */
const WIDE: readonly (readonly [number, number])[] = [
	[0x1100, 0x115f],
	[0x231a, 0x231b],
	[0x2329, 0x232a],
	[0x23e9, 0x23ec],
	[0x23f0, 0x23f0],
	[0x23f3, 0x23f3],
	[0x25fd, 0x25fe],
	[0x2614, 0x2615],
	[0x2648, 0x2653],
	[0x267f, 0x267f],
	[0x2693, 0x2693],
	[0x26a1, 0x26a1],
	[0x26aa, 0x26ab],
	[0x26bd, 0x26be],
	[0x26c4, 0x26c5],
	[0x26ce, 0x26ce],
	[0x26d4, 0x26d4],
	[0x26ea, 0x26ea],
	[0x26f2, 0x26f3],
	[0x26f5, 0x26f5],
	[0x26fa, 0x26fa],
	[0x26fd, 0x26fd],
	[0x2705, 0x2705],
	[0x270a, 0x270b],
	[0x2728, 0x2728],
	[0x274c, 0x274c],
	[0x274e, 0x274e],
	[0x2753, 0x2755],
	[0x2757, 0x2757],
	[0x2795, 0x2797],
	[0x27b0, 0x27b0],
	[0x27bf, 0x27bf],
	[0x2b1b, 0x2b1c],
	[0x2b50, 0x2b50],
	[0x2b55, 0x2b55],
	[0x2e80, 0x303e],
	[0x3041, 0x33ff],
	[0x3400, 0x4dbf],
	[0x4e00, 0x9fff],
	[0xa000, 0xa4cf],
	[0xa960, 0xa97f],
	[0xac00, 0xd7a3],
	[0xf900, 0xfaff],
	[0xfe10, 0xfe19],
	[0xfe30, 0xfe6f],
	[0xff00, 0xff60],
	[0xffe0, 0xffe6],
	[0x1f004, 0x1f004],
	[0x1f0cf, 0x1f0cf],
	[0x1f18e, 0x1f18e],
	[0x1f191, 0x1f19a],
	[0x1f200, 0x1f251],
	[0x1f300, 0x1f64f],
	[0x1f680, 0x1f6ff],
	[0x1f7e0, 0x1f7eb],
	[0x1f900, 0x1f9ff],
	[0x1fa70, 0x1faff],
	[0x20000, 0x3fffd],
];

const inRanges = (
	code: number,
	ranges: readonly (readonly [number, number])[],
): boolean => {
	let low = 0;
	let high = ranges.length - 1;
	while (low <= high) {
		const middle = (low + high) >> 1;
		const [from, to] = ranges[middle] as readonly [number, number];
		if (code < from) high = middle - 1;
		else if (code > to) low = middle + 1;
		else return true;
	}
	return false;
};

/** The columns one code point takes: 0, 1 or 2. */
export function charWidth(code: number): 0 | 1 | 2 {
	if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0;
	if (code === 0x200d || inRanges(code, ZERO)) return 0;
	return inRanges(code, WIDE) ? 2 : 1;
}

/** The columns `text` takes on screen: colors take none, wide characters two. */
export function width(text: string): number {
	let columns = 0;
	for (const char of strip(text))
		columns += charWidth(char.codePointAt(0) ?? 0);
	return columns;
}

/** `text` with spaces after it up to `columns` columns. */
export const pad = (text: string, columns: number): string =>
	text + " ".repeat(Math.max(0, columns - width(text)));

/** The colorless text cut to at most `columns` columns, never through a wide character. */
function cut(text: string, columns: number): [head: string, rest: string] {
	let used = 0;
	let at = 0;
	const chars = [...text];
	for (; at < chars.length; at++) {
		const w = charWidth(chars[at]?.codePointAt(0) ?? 0);
		if (used + w > columns) break;
		used += w;
	}
	return [chars.slice(0, at).join(""), chars.slice(at).join("")];
}

/** A line wrapped to `room` columns: as it is when it fits, else its text without colors. */
function fit(line: string, room: number): string[] {
	if (width(line) <= room) return [line];
	const out: string[] = [];
	let rest = strip(line);
	while (width(rest) > room) {
		const [head] = cut(rest, room);
		const space = head.lastIndexOf(" ");
		const take = space > head.length / 2 ? head.slice(0, space + 1) : head;
		out.push(take.trimEnd());
		rest = rest.slice(take.length);
	}
	if (rest !== "") out.push(rest);
	return out;
}

/** How a box is drawn. */
export interface BoxOptions {
	/** Written on the top edge. */
	readonly title?: string;
	/** The width of the terminal: longer lines wrap. 100 by default. */
	readonly columns?: number;
}

/** Lines in a rounded box, edges in the structure color and two spaces of padding. */
export function box(
	paint: Paint,
	lines: readonly string[],
	options: BoxOptions = {},
): string[] {
	const edge = (text: string) => paint.role("faint", text);
	const room = Math.max(10, (options.columns ?? 100) - 6);
	const body = lines.flatMap((line) => fit(line, room));
	const title = safeText(options.title ?? "");
	const inner =
		Math.max(0, ...body.map(width), title ? width(title) + 2 : 0) + 4;
	const head = title ? ` ${paint.bold(paint.role("ink", title))} ` : "";
	const top = `${edge("╭─")}${head}${edge(`${"─".repeat(Math.max(0, inner - 1 - width(head)))}╮`)}`;
	const rows = body.map(
		(line) => `${edge("│")}  ${pad(line, inner - 4)}  ${edge("│")}`,
	);
	return [top, ...rows, edge(`╰${"─".repeat(inner)}╯`)];
}

/** The theme a terminal asks for: `AFORA_THEME`, else the background `COLORFGBG` names, else dark. */
export function themeOf(
	env: Readonly<Record<string, string | undefined>> = {},
): Theme {
	const asked = env.AFORA_THEME;
	if (asked === "dark" || asked === "light") return asked;
	const background = Number(env.COLORFGBG?.split(";").pop());
	// The background color of COLORFGBG: 7 and 15 are white, 9 to 14 light colors.
	if (background === 7 || (background >= 9 && background <= 15)) return "light";
	return "dark";
}
