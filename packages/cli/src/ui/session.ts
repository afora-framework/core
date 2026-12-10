/**
 * What a screen needs to draw: the `Io`, how the run is shown, the painter,
 * the words of the language and the width of the terminal. Ink is loaded
 * here, by a dynamic import, and only when a screen moves or asks.
 */
import {
	detectLanguage,
	type Language,
	type Messages,
	messagesOf,
} from "../i18n";
import type { Io } from "../io";
import { type Display, displayOf, type ModeFlags } from "../mode";
import { type Paint, painter, width } from "./theme";

/** The narrowest width a screen is laid out for. */
const MIN_COLUMNS = 20;

/** The rows assumed when the terminal does not say. */
const DEFAULT_ROWS = 24;

const noop = () => {};

/** A run of the interface. */
export interface Session {
	readonly io: Io;
	readonly display: Display;
	/** The painter of standard output. */
	readonly paint: Paint;
	/** The painter of standard error: no color when it is not a terminal (`2> file`). */
	readonly errPaint: Paint;
	readonly language: Language;
	readonly m: Messages;
	/** The width of the terminal, in columns: at least 20. */
	readonly columns: number;
	/** The height of the terminal, in rows; `undefined` when unknown. */
	readonly rows: number | undefined;
}

/** How a session is opened. */
export interface SessionOptions extends ModeFlags {
	/** The command the session shows (`mcp` is always plain). */
	readonly command?: string;
	/** `--lang`. */
	readonly lang?: string;
}

/**
 * A session on `io`: its mode by the rules of `displayOf`, its language by
 * those of `detectLanguage` (English in plain and json, without asking the
 * machine), its width from the terminal or `COLUMNS`.
 */
export function sessionOf(io: Io, options: SessionOptions = {}): Session {
	const display = displayOf(io, options.command, options);
	const quiet = display.mode === "plain" || display.mode === "json";
	const language = quiet
		? "en"
		: detectLanguage(options.lang, io.env, io.locale);
	const known = (value: number | undefined) =>
		value !== undefined && Number.isFinite(value) && value > 0
			? Math.floor(value)
			: undefined;
	const columns = Math.max(
		MIN_COLUMNS,
		known(io.columns) ?? known(Number(io.env?.COLUMNS)) ?? 80,
	);
	return {
		io,
		display,
		paint: painter(display.level, display.theme),
		errPaint: painter(io.isErrTTY ? display.level : 0, display.theme),
		language,
		m: messagesOf(language),
		columns,
		rows: known(io.rows) ?? known(Number(io.env?.LINES)),
	};
}

/** A choice of a select. */
export interface Choice {
	readonly value: string;
	readonly label: string;
	/** Shown after the label, muted. */
	readonly hint?: string;
}

/** What the Ink screens offer, typed without React, so the types of `@afora/cli/ui` do not need it. */
export interface RichScreens {
	live(io: Io, frame: Frame, until: Promise<unknown> | number): Promise<void>;
	select(
		io: Io,
		props: {
			readonly paint: Paint;
			readonly m: Messages;
			readonly title: string;
			readonly choices: readonly Choice[];
		},
	): Promise<string | undefined>;
}

/** The Ink screens, loaded when a screen moves or asks. */
export const loadRich = (): Promise<RichScreens> => import("./rich");

/** Writes lines to standard output (or error), each ending with a newline. */
export function print(
	s: Session,
	lines: readonly string[],
	stream: "out" | "err" = "out",
): void {
	if (lines.length === 0) return;
	const text = `${lines.join("\n")}\n`;
	if (stream === "err") s.io.err(text);
	else s.io.out(text);
}

/** What a moving screen draws at a tick, `ms` after it started; `ms` is Infinity for the last frame. */
export type Frame = (tick: number, ms: number) => readonly string[];

/**
 * Draws `frame` moving for `ms` (or until a promise settles) when the
 * session moves, then leaves its last frame; otherwise prints the last
 * frame at once.
 */
export async function animate(
	s: Session,
	frame: Frame,
	until: number | Promise<unknown>,
): Promise<void> {
	// A frame taller than the terminal cannot be redrawn in place: it would
	// leave partial copies in the scrollback, so it is drawn once.
	// Rows as the terminal wraps them, not lines.
	const rows = frame(0, Number.POSITIVE_INFINITY).reduce(
		(sum, line) => sum + Math.max(1, Math.ceil(width(line) / s.columns)),
		0,
	);
	const fits = rows + 2 < (s.rows ?? DEFAULT_ROWS);
	if (s.display.motion && fits) {
		const rich = await loadRich();
		await rich.live(s.io, frame, until);
		return;
	}
	if (typeof until !== "number") await until.then(noop, noop);
	print(s, frame(0, Number.POSITIVE_INFINITY));
}
