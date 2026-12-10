/**
 * `@afora/cli/ui`: the interface of `afora` for another command line of
 * afora (`create-afora`): the mode of a terminal, the painter in afora's
 * colors, the banner, a select, steps with a spinner and the box of next
 * steps, in English or Portuguese. Importing it does not load React: Ink is
 * imported, by a dynamic import, only when a screen moves or asks, which
 * happens in rich mode only.
 *
 * ```ts
 * import { banner, nextSteps, select, sessionOf, steps } from "@afora/cli/ui";
 *
 * const s = sessionOf(processIo(), { lang: "pt" });
 * await banner(s, { version: "27.1.0" });
 * const template = await select(s, "Which template?", [
 * 	{ value: "memory", label: "memory", hint: "in-memory repositories" },
 * ]);
 * await steps(s, [{ label: "copy the template", run: copy }]);
 * nextSteps(s, ["cd my-app", "bun install", "bun run test"]);
 * ```
 */
import { BANNER_MS, type BannerOptions, bannerLines } from "./banner";
import { indent, nextStepsBox, stepsLines } from "./screens";
import { animate, type Choice, loadRich, print, type Session } from "./session";

export {
	detectLanguage,
	en,
	LANGUAGES,
	type Language,
	LINE,
	languageOf,
	type Messages,
	messagesOf,
	pt,
} from "../i18n";
export {
	type InStream,
	type Io,
	type OutStream,
	processIo,
	type Terminal,
} from "../io";
export {
	colorLevel,
	type Display,
	displayOf,
	type ModeFlags,
	type OutputMode,
	outputMode,
} from "../mode";
export { closest } from "../suggest";
export { BANNER_MS, type BannerOptions, bannerLines, NARROW } from "./banner";
export {
	LOGO_HEIGHT,
	LOGO_WIDTH,
	logoLines,
	SUNRISE,
	sunriseLines,
} from "./logo";
export {
	indent,
	layerBar,
	nextStepsBox,
	pointer,
	spinner,
	stepsLines,
	symbols,
	TICK_MS,
} from "./screens";
export {
	animate,
	type Choice,
	type Frame,
	print,
	type Session,
	type SessionOptions,
	sessionOf,
} from "./session";
export {
	type BoxOptions,
	box,
	type ColorLevel,
	charWidth,
	mix,
	PALETTES,
	type Paint,
	pad,
	painter,
	type Rgb,
	type Role,
	safeText,
	strip,
	type Theme,
	themeOf,
	width,
} from "./theme";

/** The banner: the symbol rising from the horizon when the session moves, the word, the line and the version. Nothing in plain and json. */
export async function banner(
	s: Session,
	options: Omit<BannerOptions, "ms" | "columns"> = {},
): Promise<void> {
	if (s.display.mode === "plain" || s.display.mode === "json") return;
	await animate(
		s,
		(_tick, ms) => bannerLines(s.paint, { ...options, columns: s.columns, ms }),
		BANNER_MS,
	);
}

/**
 * Asks `title` with a select (arrows, type to filter, enter, esc) in rich
 * mode; the value chosen, or `undefined` when cancelled. Outside rich mode
 * there is no one to ask: it gives `undefined`, and the caller asks for a
 * flag instead.
 */
export async function select(
	s: Session,
	title: string,
	choices: readonly Choice[],
): Promise<string | undefined> {
	if (s.display.mode !== "rich") return undefined;
	const rich = await loadRich();
	return rich.select(s.io, { paint: s.paint, m: s.m, title, choices });
}

/** A step of `steps`. */
export interface Step {
	readonly label: string;
	readonly run: () => Promise<void> | void;
}

/**
 * Runs `list` in order, drawing the steps (✓ done, the current one
 * spinning) live when the session moves, and the finished list otherwise
 * (nothing in plain and json). A step that throws stops the others; the
 * error is thrown again once the screen is down.
 */
export async function steps(s: Session, list: readonly Step[]): Promise<void> {
	const labels = list.map((step) => step.label);
	let done = 0;
	const work = (async () => {
		for (const step of list) {
			await step.run();
			done++;
		}
	})();
	// Handled at once: a step that fails before the screen is up must reach
	// the caller through `await work`, not as an unhandled rejection.
	const settled = work.then(
		() => {},
		() => {},
	);
	if (s.display.mode === "plain" || s.display.mode === "json") {
		await work;
		return;
	}
	await animate(
		s,
		(tick) => indent(stepsLines(s.paint, labels, done, tick)),
		settled,
	);
	await work;
}

/** The box of next steps, numbered (nothing in plain and json). */
export function nextSteps(s: Session, commands: readonly string[]): void {
	if (s.display.mode === "plain" || s.display.mode === "json") return;
	print(s, indent(nextStepsBox(s.paint, s.m, commands, s.columns - 2)));
}
