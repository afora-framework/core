/**
 * The screens of the interactive terminal, on Ink: the only module of
 * `@afora/cli` that imports `ink` and `react`. It is loaded with a dynamic
 * import in rich mode only, so plain and colored output never load React.
 * Each screen is mounted on the streams of the `Io` and unmounted before
 * its promise settles.
 */
import { Box, render, Text, useApp, useInput } from "ink";
import { type ReactElement, useEffect, useRef, useState } from "react";
import type { Messages } from "../i18n";
import type { Io } from "../io";
import { pointer, symbols, TICK_MS } from "./screens";
import type { Choice, Frame } from "./session";
import type { Paint } from "./theme";
import { pad, safeText, width } from "./theme";

/** Mounts a screen on the streams of `io`, waits until it exits, and gives what it answered. */
async function mount<T>(
	io: Io,
	screen: (done: (value: T) => void) => ReactElement,
): Promise<T> {
	let answer!: T;
	const app = render(
		screen((value) => {
			answer = value;
		}),
		{
			stdout: io.terminal?.stdout as NodeJS.WriteStream,
			stdin: io.terminal?.stdin as NodeJS.ReadStream,
			stderr: (io.terminal?.stderr ??
				io.terminal?.stdout) as NodeJS.WriteStream,
			exitOnCtrlC: false,
			patchConsole: false,
		},
	);
	try {
		await app.waitUntilExit();
	} finally {
		app.unmount();
	}
	return answer;
}

/** A frame counter that ticks every `ms` while mounted, and the ms since it was. */
function useClock(ms = TICK_MS): { tick: number; elapsed: number } {
	const start = useRef(performance.now());
	const [tick, setTick] = useState(0);
	useEffect(() => {
		const id = setInterval(() => setTick((t) => t + 1), ms);
		return () => clearInterval(id);
	}, [ms]);
	return { tick, elapsed: performance.now() - start.current };
}

export interface LiveProps {
	readonly frame: Frame;
	/** The screen stays until this settles, then draws its last frame and exits. */
	readonly until: Promise<unknown>;
	/** How often it redraws, in ms. */
	readonly every?: number;
}

/** A screen redrawn every few ms until `until` settles, then left on its last frame. */
export function Live({ frame, until, every = 16 }: LiveProps) {
	const { exit } = useApp();
	const { elapsed } = useClock(every);
	const [finished, setFinished] = useState(false);
	useEffect(() => {
		let alive = true;
		const end = () => {
			if (alive) setFinished(true);
		};
		until.then(end, end);
		return () => {
			alive = false;
		};
	}, [until]);
	useEffect(() => {
		if (!finished) return;
		const id = setTimeout(() => exit(), 0);
		return () => clearTimeout(id);
	}, [finished, exit]);
	const lines = finished
		? frame(Math.floor(elapsed / TICK_MS), Number.POSITIVE_INFINITY)
		: frame(Math.floor(elapsed / TICK_MS), elapsed);
	return <Text>{lines.join("\n")}</Text>;
}

/** Draws `frame` live until `until` settles (or for `ms` when it is a number), then leaves its last frame. */
export function live(
	io: Io,
	frame: Frame,
	until: Promise<unknown> | number,
): Promise<void> {
	const done =
		typeof until === "number"
			? new Promise<void>((resolve) => setTimeout(resolve, until))
			: until;
	return mount<void>(io, () => <Live frame={frame} until={done} />);
}

export interface SelectProps {
	readonly paint: Paint;
	readonly m: Messages;
	readonly title: string;
	readonly choices: readonly Choice[];
	readonly onDone: (value: string | undefined) => void;
}

/** How many choices show at once. */
const WINDOW = 10;

/**
 * A select: ↑ and ↓ move, typing filters, enter chooses, esc (or ctrl-c)
 * cancels. Once answered it leaves one line: the question and the answer.
 */
export function Select({
	paint,
	m,
	title: rawTitle,
	choices: rawChoices,
	onDone,
}: SelectProps) {
	// Labels, hints and the title may come from outside: control characters escaped.
	const title = safeText(rawTitle);
	const choices = rawChoices.map((choice) => ({
		...choice,
		label: safeText(choice.label),
		...(choice.hint === undefined ? {} : { hint: safeText(choice.hint) }),
	}));
	const { exit } = useApp();
	const { tick } = useClock(TICK_MS);
	const [filter, setFilter] = useState("");
	const [cursor, setCursor] = useState(0);
	const [answer, setAnswer] = useState<{ value?: string } | undefined>();
	const s = symbols(paint);
	const shown = choices.filter((choice) =>
		`${choice.label} ${choice.hint ?? ""}`
			.toLowerCase()
			.includes(filter.toLowerCase()),
	);
	const at = Math.min(cursor, Math.max(0, shown.length - 1));

	useInput((input, key) => {
		if (answer) return;
		if (key.escape || (key.ctrl && input === "c")) setAnswer({});
		else if (key.return) {
			const chosen = shown[at];
			if (chosen) setAnswer({ value: chosen.value });
		} else if (key.upArrow) {
			setCursor((c) => (c <= 0 ? Math.max(0, shown.length - 1) : c - 1));
		} else if (key.downArrow || key.tab) {
			setCursor((c) => (c >= shown.length - 1 ? 0 : c + 1));
		} else if (key.backspace || key.delete) {
			setFilter((f) => f.slice(0, -1));
			setCursor(0);
		} else if (input && !key.ctrl && !key.meta) {
			setFilter((f) => f + input);
			setCursor(0);
		}
	});

	useEffect(() => {
		if (!answer) return;
		onDone(answer.value);
		const id = setTimeout(() => exit(), 0);
		return () => clearTimeout(id);
	}, [answer, onDone, exit]);

	if (answer) {
		const label = choices.find(
			(choice) => choice.value === answer.value,
		)?.label;
		return (
			<Box paddingLeft={2}>
				<Text>
					{answer.value === undefined
						? `${s.bad} ${paint.role("muted", title)} ${paint.role("faint", m.cancelled)}`
						: `${s.done} ${paint.bold(paint.role("ink", title))} ${paint.role("amber", label ?? "")}`}
				</Text>
			</Box>
		);
	}

	const first = Math.max(
		0,
		Math.min(at - Math.floor(WINDOW / 2), shown.length - WINDOW),
	);
	const visible = shown.slice(first, first + WINDOW);
	const name = Math.max(0, ...choices.map((choice) => width(choice.label))) + 3;
	return (
		<Box flexDirection="column" paddingLeft={2}>
			<Text>
				{`${s.ask} ${paint.bold(paint.role("ink", title))} ${filter ? paint.role("amber", safeText(filter)) : paint.role("faint", m.filter)}`}
			</Text>
			{visible.map((choice, i) => {
				const active = first + i === at;
				const hint = choice.hint ?? "";
				return (
					<Text key={choice.value}>
						{active
							? `${pointer(paint, tick)} ${pad(paint.bold(paint.role("amber", choice.label)), name)}${paint.role("muted", hint)}`
							: `  ${pad(paint.role("ink", choice.label), name)}${paint.role("faint", hint)}`}
					</Text>
				);
			})}
			{shown.length > WINDOW ? (
				<Text>{paint.role("faint", `  … ${shown.length - WINDOW}`)}</Text>
			) : null}
			{shown.length === 0 ? (
				<Text>{paint.role("faint", `  ${m.noMatch}`)}</Text>
			) : null}
			<Text> </Text>
			<Text>{paint.role("faint", m.keys)}</Text>
		</Box>
	);
}

/** Asks `title` with a select on the terminal of `io`; the value chosen, or `undefined` when cancelled. */
export function select(
	io: Io,
	props: Omit<SelectProps, "onDone">,
): Promise<string | undefined> {
	return mount<string | undefined>(io, (done) => (
		<Select {...props} onDone={done} />
	));
}
