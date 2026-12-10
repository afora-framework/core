/**
 * The afora symbol in a terminal: its 13 rounded bars drawn in braille dots
 * (2 × 4 per cell), one bar per line, each line in the color the vertical
 * gradient of the symbol has there. The geometry is that of
 * `.github/assets/brand/afora-symbol-fluid-dark.svg`, copied here once:
 * nothing reads the SVG when afora runs. Every glyph is a braille pattern
 * (U+2800 to U+28FF, one column wide) or a space.
 */
import { mix, type Paint, type Rgb, type Theme } from "./theme";

type Kind = "fill" | "faint" | "horizon";
type Segment = readonly [x: number, width: number, kind: Kind];

/** The bars of the symbol, by line: `x` and width in SVG units; `faint` bars have an opacity of .42. */
const ROWS: readonly {
	readonly y: number;
	readonly segments: readonly Segment[];
}[] = [
	{ y: 58.5, segments: [[111, 18, "fill"]] },
	{ y: 69.5, segments: [[95, 47.2, "fill"]] },
	{
		y: 80.5,
		segments: [
			[87, 35.5, "fill"],
			[128.5, 35.8, "faint"],
		],
	},
	{
		y: 91.5,
		segments: [
			[71, 47.8, "fill"],
			[124.8, 46.4, "faint"],
		],
	},
	{
		y: 102.5,
		segments: [
			[71, 53.8, "fill"],
			[130.8, 56.9, "faint"],
		],
	},
	{ y: 113.5, segments: [[63, 126.7, "fill"]] },
	{ y: 124.5, segments: [[63, 130, "horizon"]] },
	{
		y: 135.5,
		segments: [
			[63, 55.1, "fill"],
			[124.1, 65.6, "faint"],
		],
	},
	{
		y: 146.5,
		segments: [
			[71, 64.5, "fill"],
			[141.5, 46.2, "faint"],
		],
	},
	{ y: 157.5, segments: [[79, 100.2, "fill"]] },
	{
		y: 168.5,
		segments: [
			[87, 39, "fill"],
			[132, 32.3, "faint"],
		],
	},
	{ y: 179.5, segments: [[95, 47.2, "fill"]] },
	{ y: 190.5, segments: [[111, 18, "fill"]] },
];
const BAR_HEIGHT = 7;
const RADIUS = 3.5;
const GRADIENT_Y: readonly [number, number] = [58, 198];
const FAINT_OPACITY = 0.42;

/** The stops of the gradient of the symbol, by theme (the two fluid SVGs). */
const STOPS: Readonly<Record<Theme, readonly (readonly [number, Rgb])[]>> = {
	dark: [
		[0, [255, 214, 138]],
		[0.28, [245, 150, 95]],
		[0.5, [255, 107, 61]],
		[0.72, [111, 165, 128]],
		[1, [62, 132, 129]],
	],
	light: [
		[0, [240, 180, 76]],
		[0.28, [238, 139, 78]],
		[0.5, [228, 87, 46]],
		[0.72, [78, 124, 91]],
		[1, [33, 80, 79]],
	],
};

function gradientAt(theme: Theme, y: number): Rgb {
	const stops = STOPS[theme];
	const t = Math.min(
		Math.max((y - GRADIENT_Y[0]) / (GRADIENT_Y[1] - GRADIENT_Y[0]), 0),
		1,
	);
	for (let i = 1; i < stops.length; i++) {
		const [o1, c1] = stops[i] as readonly [number, Rgb];
		const [o0, c0] = stops[i - 1] as readonly [number, Rgb];
		if (t <= o1) return mix([c0, c1], (t - o0) / (o1 - o0));
	}
	return (stops[stops.length - 1] as readonly [number, Rgb])[1];
}

/** The color of a segment on the paper of the theme: the gradient at its line, the ink, or the blend at .42. */
function colorOf(paint: Paint, row: number, kind: Kind): Rgb {
	if (kind === "horizon") return paint.palette.ink;
	const color = gradientAt(paint.theme, (ROWS[row]?.y ?? 0) + BAR_HEIGHT / 2);
	return kind === "faint"
		? mix([paint.palette.paper, color], FAINT_OPACITY)
		: color;
}

/** One braille dot is 11/4 units square: one bar pitch (11 units) is one cell, 4 dots tall. */
const DOT = 11 / 4;
/** The columns of the symbol: 48 dots of 2.75 units cover its 130 units. */
const COLUMNS = 24;
const X0 = 128 - (COLUMNS * 2 * DOT) / 2;
/** The bar sits on the first three dot rows of its cell; the fourth is the gap. */
const Y_PAD = (3 * DOT - BAR_HEIGHT) / 2;
/** Samples per side of a dot, and the share of a dot a bar must cover. */
const SAMPLES = 6;
const THRESHOLD = 0.5;

function inside(px: number, py: number, x: number, w: number): boolean {
	const top = Y_PAD;
	if (px < x || px > x + w || py < top || py > top + BAR_HEIGHT) return false;
	const r = Math.min(RADIUS, w / 2, BAR_HEIGHT / 2);
	const cx = Math.min(Math.max(px, x + r), x + w - r);
	const cy = Math.min(Math.max(py, top + r), top + BAR_HEIGHT - r);
	return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

/** The dots of a line: for 3 dot rows × 48 dot columns, the segment there, or -1. `front` cuts the bars at an x. */
function raster(row: number, front: number): Int8Array[] {
	const segments = ROWS[row]?.segments ?? [];
	const lines = [0, 1, 2].map(() => new Int8Array(COLUMNS * 2).fill(-1));
	segments.forEach(([x, w], s) => {
		const shown = Math.min(w, front - x);
		if (shown <= 0) return;
		for (let dr = 0; dr < 3; dr++) {
			for (let dc = 0; dc < COLUMNS * 2; dc++) {
				let hit = 0;
				for (let i = 0; i < SAMPLES; i++) {
					for (let j = 0; j < SAMPLES; j++) {
						const px = X0 + (dc + (j + 0.5) / SAMPLES) * DOT;
						const py = (dr + (i + 0.5) / SAMPLES) * DOT;
						if (inside(px, py, x, shown)) hit++;
					}
				}
				if (hit / (SAMPLES * SAMPLES) >= THRESHOLD) {
					(lines[dr] as Int8Array)[dc] = s;
				}
			}
		}
	});
	return lines;
}

/** The bits of a braille dot: column 0 is rows 0, 1, 2 = 0x01, 0x02, 0x04; column 1 is 0x08, 0x10, 0x20. */
const BIT = [
	[0x01, 0x08],
	[0x02, 0x10],
	[0x04, 0x20],
] as const;

/** Without color, a faint bar keeps every other dot of its edges: lighter, as .42 reads. */
const faintDot = (dr: number, dc: number) => dr === 1 || dc % 2 === 0;

const full = new Map<number, readonly Int8Array[]>();

function line(
	paint: Paint,
	row: number,
	front = Number.POSITIVE_INFINITY,
): string {
	let dots = front === Number.POSITIVE_INFINITY ? full.get(row) : undefined;
	if (dots === undefined) {
		dots = raster(row, front);
		if (front === Number.POSITIVE_INFINITY) full.set(row, dots);
	}
	const segments = ROWS[row]?.segments ?? [];
	let out = "";
	for (let column = 0; column < COLUMNS; column++) {
		let bits = 0;
		const votes = new Map<number, number>();
		for (let dr = 0; dr < 3; dr++) {
			for (let k = 0; k < 2; k++) {
				const s = (dots[dr] as Int8Array)[column * 2 + k] as number;
				if (s < 0) continue;
				const kind = (segments[s] as Segment)[2];
				if (
					paint.level === 0 &&
					kind === "faint" &&
					!faintDot(dr, column * 2 + k)
				)
					continue;
				bits |= BIT[dr as 0 | 1 | 2][k as 0 | 1];
				votes.set(s, (votes.get(s) ?? 0) + 1);
			}
		}
		if (bits === 0) {
			out += " ";
			continue;
		}
		const glyph = String.fromCharCode(0x2800 + bits);
		// One color per cell: that of the segment holding most of its dots.
		const s =
			[...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
		out += paint.rgb(colorOf(paint, row, (segments[s] as Segment)[2]), glyph);
	}
	return out;
}

/** The columns and lines of the symbol. */
export const LOGO_WIDTH = COLUMNS;
export const LOGO_HEIGHT = ROWS.length;

/** The symbol, one string per line, each `LOGO_WIDTH` columns. */
export function logoLines(paint: Paint): string[] {
	return ROWS.map((_, row) => line(paint, row));
}

/** The timing of the sunrise: each line starts `stagger` ms after the one nearer the horizon, and grows in `grow` ms. */
export const SUNRISE = { stagger: 45, grow: 190, total: 6 * 45 + 190 } as const;

const HORIZON = ROWS.findIndex((row) =>
	row.segments.some((segment) => segment[2] === "horizon"),
);

/** The symbol `ms` into the sunrise: lines appear from the horizon outward, each growing from its left edge. */
export function sunriseLines(paint: Paint, ms: number): string[] {
	return ROWS.map((row, index) => {
		const start = Math.abs(index - HORIZON) * SUNRISE.stagger;
		const p = Math.min(Math.max((ms - start) / SUNRISE.grow, 0), 1);
		if (p === 0) return " ".repeat(COLUMNS);
		if (p === 1) return line(paint, index);
		const left = Math.min(...row.segments.map((s) => s[0]));
		const right = Math.max(...row.segments.map((s) => s[0] + s[1]));
		const eased = 1 - (1 - p) ** 3;
		return line(paint, index, left + (right - left) * eased);
	});
}
