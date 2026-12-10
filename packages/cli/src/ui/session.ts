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
import { type Paint, painter } from "./theme";

/** A run of the interface. */
export interface Session {
	readonly io: Io;
	readonly display: Display;
	readonly paint: Paint;
	readonly language: Language;
	readonly m: Messages;
	/** The width of the terminal, in columns. */
	readonly columns: number;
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
	const columns = io.columns ?? (Number(io.env?.COLUMNS) || 80);
	return {
		io,
		display,
		paint: painter(display.level, display.theme),
		language,
		m: messagesOf(language),
		columns,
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
	if (s.display.motion) {
		const rich = await loadRich();
		await rich.live(s.io, frame, until);
		return;
	}
	if (typeof until !== "number") await until.catch(() => {});
	print(s, frame(0, Number.POSITIVE_INFINITY));
}
