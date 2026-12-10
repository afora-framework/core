import type { Io } from "./io";
import { type ColorLevel, type Theme, themeOf } from "./ui/theme";

/**
 * How `afora` shows a command.
 *
 * - `plain`: the output of `afora-codegen`, byte for byte, in English.
 * - `color`: the same facts painted in afora's colors, without motion or
 *   prompts (a terminal whose input is not one).
 * - `rich`: the interface of a terminal: the banner, live screens, prompts.
 * - `json`: one JSON document on standard output, for scripts and agents.
 */
export type OutputMode = "plain" | "color" | "rich" | "json";

/** The global flags that choose the mode. */
export interface ModeFlags {
	readonly plain?: boolean;
	readonly json?: boolean;
	/** `false` for `--no-motion`. */
	readonly motion?: boolean;
}

/** How a run is shown: the mode, its colors and whether it moves. */
export interface Display {
	readonly mode: OutputMode;
	/** 0 in plain and json. */
	readonly level: ColorLevel;
	readonly theme: Theme;
	/** Animation: only in rich mode, without `--no-motion` or `AFORA_NO_MOTION`. */
	readonly motion: boolean;
}

/** Whether an environment variable is set to something that means yes. */
const on = (value: string | undefined) =>
	value !== undefined && value !== "" && value !== "0" && value !== "false";

/**
 * The colors a terminal shows: `FORCE_COLOR` (1, 2 or 3), `COLORTERM`
 * (`truecolor`, `24bit`), the terminals known to show true color
 * (`TERM_PROGRAM`), a `TERM` with 256, else the 16 basic ones.
 */
export function colorLevel(
	env: Readonly<Record<string, string | undefined>>,
): ColorLevel {
	const force = env.FORCE_COLOR;
	if (force === "1" || force === "2" || force === "3") {
		return Number(force) as ColorLevel;
	}
	const colorterm = (env.COLORTERM ?? "").toLowerCase();
	if (colorterm === "truecolor" || colorterm === "24bit") return 3;
	const program = env.TERM_PROGRAM ?? "";
	if (
		["iTerm.app", "vscode", "WezTerm", "ghostty", "Hyper", "Tabby"].includes(
			program,
		)
	) {
		return 3;
	}
	if ((env.TERM ?? "").includes("256")) return 2;
	return 1;
}

/**
 * How `command` is shown. Plain for `afora mcp` (its standard output is
 * the protocol), for `--plain`, for an `Io` without an environment, with
 * `NO_COLOR`, `FORCE_COLOR=0`, `TERM=dumb` or `CI`, and when standard output
 * is not a terminal. `--json` gives json (but `mcp` stays plain). Rich when
 * standard input is a terminal too; color otherwise. `FORCE_COLOR` sets the
 * color level, and never turns a plain run into a colored one, so piped
 * output stays that of `afora-codegen`.
 */
export function displayOf(
	io: Io,
	command: string | undefined,
	flags: ModeFlags = {},
): Display {
	const env = io.env;
	const quiet = (mode: OutputMode): Display => ({
		mode,
		level: 0,
		theme: "dark",
		motion: false,
	});
	if (command === "mcp") return quiet("plain");
	if (flags.json) return quiet("json");
	if (!env || flags.plain) return quiet("plain");
	if (
		// NO_COLOR counts when set and not empty, whatever its value.
		(env.NO_COLOR !== undefined && env.NO_COLOR !== "") ||
		env.FORCE_COLOR === "0" ||
		env.FORCE_COLOR === "false" ||
		env.TERM === "dumb" ||
		on(env.CI) ||
		!io.isTTY
	) {
		return quiet("plain");
	}
	const rich = io.terminal?.stdin.isTTY === true;
	return {
		mode: rich ? "rich" : "color",
		level: colorLevel(env),
		theme: themeOf(env),
		motion: rich && flags.motion !== false && !on(env.AFORA_NO_MOTION),
	};
}

/** The mode of `command`: `displayOf(io, command, flags).mode`. */
export function outputMode(
	io: Io,
	command: string | undefined,
	flags: ModeFlags = {},
): OutputMode {
	return displayOf(io, command, flags).mode;
}
