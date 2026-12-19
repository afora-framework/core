/**
 * The commands of `afora` in color, rich and json modes: the banner and the
 * help, the errors, the screens of `check` and `generate`, the agent prompt
 * of `init`, the colored status lines of the other commands, and the one
 * JSON document of `--json`. Plain mode never comes here.
 */
import { relative } from "node:path";
import type { CodegenEvent, PrintedLine, Reporter } from "@afora/codegen/cli";
import { BANNER_MS, bannerLines } from "./ui/banner";
import {
	checkSummary,
	commandHelpLines,
	didYouMean,
	type FileView,
	fileLines,
	generateSummary,
	helpLines,
	type IssueView,
	indent,
	issueLines,
	type MisuseView,
	misuseLines,
	progressLine,
	symbols,
	treeLines,
	treeOf,
	warningLines,
} from "./ui/screens";
import { animate, loadRich, print, type Session } from "./ui/session";
import { safeText } from "./ui/theme";

/** The banner, moving when the session moves, then the two-column help. */
export async function showHelp(
	s: Session,
	version: string | undefined,
	usage?: string,
): Promise<void> {
	if (usage !== undefined) {
		print(s, commandHelpLines(s.paint, usage));
		return;
	}
	const options = { ...(version ? { version } : {}), columns: s.columns };
	await animate(
		s,
		(_tick, ms) => bannerLines(s.paint, { ...options, ms }),
		BANNER_MS,
	);
	print(s, helpLines(s.paint, s.m));
}

/** The versions, the package names in amber, and the warning in orange. */
export function showVersion(
	s: Session,
	report: { readonly lines: readonly string[]; readonly warning?: string },
): void {
	print(
		s,
		report.lines.map((line) => {
			const safe = safeText(line);
			const space = safe.indexOf(" ");
			return `${s.paint.role("amber", safe.slice(0, space))}${s.paint.role("ink", safe.slice(space))}`;
		}),
	);
	if (report.warning) {
		print(
			s,
			[
				`${symbols(s.errPaint).bad} ${s.errPaint.role("orange", safeText(report.warning))}`,
			],
			"err",
		);
	}
}

/** A misuse, on standard error. */
export function showMisuse(s: Session, misuse: MisuseView): void {
	print(s, misuseLines(s.errPaint, s.m, misuse), "err");
}

/** The status words a command of `@afora/codegen` starts a line with, and how each is marked. */
const STATUS: readonly (readonly [string, "ok" | "same" | "bad"])[] = [
	["wrote ", "ok"],
	["created ", "ok"],
	["updated ", "ok"],
	["removed ", "ok"],
	["unchanged ", "same"],
	["refused ", "bad"],
	["stale ", "bad"],
	["skipped ", "bad"],
];

/** A printed line, with a mark and a color when it starts with a status word. */
function statusLine(s: Session, line: PrintedLine): string {
	// Newlines and tabs are kept: a line may be a whole document or a usage.
	if (line.raw) return safeText(line.text, KEEP);
	// Standard error is painted only when it is a terminal.
	const paint = line.stream === "err" ? s.errPaint : s.paint;
	const marks = symbols(paint);
	for (const [word, kind] of STATUS) {
		if (!line.text.startsWith(word)) continue;
		const rest = safeText(line.text.slice(word.length), KEEP);
		const head = word.trimEnd();
		if (kind === "ok") {
			return `  ${marks.ok} ${paint.role("ink", head)} ${paint.role("ink", rest)}`;
		}
		if (kind === "same") {
			return `  ${marks.same} ${paint.role("muted", head)} ${paint.role("muted", rest)}`;
		}
		return `  ${marks.bad} ${paint.role("orange", head)} ${paint.role("ink", rest)}`;
	}
	return safeText(line.text, KEEP);
}

/** The control characters a printed line keeps. */
const KEEP = "\n\t";

/** How a package names the lines of an event: `linesOf` of `@afora/codegen/cli`. */
export type LinesOf = (event: CodegenEvent) => readonly PrintedLine[];

/** The lines of an event, by the package's `linesOf`, or those of a plain line event without it. */
const linesFor = (event: CodegenEvent, linesOf?: LinesOf) =>
	linesOf ? linesOf(event) : event.kind === "line" ? [event] : [];

/**
 * A reporter for the commands that stay plain in a terminal (`extract`,
 * `schema`, `validators`, `diagram`, `client`, `init`): every line as the
 * package prints it, a status word marked and colored.
 */
export function statusReporter(s: Session, linesOf?: LinesOf): Reporter {
	return (event) => {
		for (const line of linesFor(event, linesOf)) {
			const text = statusLine(s, line);
			const end = line.raw ? "" : "\n";
			if (line.stream === "err") s.io.err(`${text}${end}`);
			else s.io.out(`${text}${end}`);
		}
	};
}

/** What a run of `check` or `generate` reported. */
interface Report {
	readonly loaded?: Extract<CodegenEvent, { kind: "loaded" }>;
	readonly issues: readonly IssueView[];
	readonly warnings: readonly IssueView[];
	readonly files: readonly FileView[];
	readonly lines: readonly Extract<CodegenEvent, { kind: "line" }>[];
	readonly valid: boolean;
}

function reportOf(events: readonly CodegenEvent[]): Report {
	const loaded = events.find(
		(event): event is Extract<CodegenEvent, { kind: "loaded" }> =>
			event.kind === "loaded",
	);
	return {
		...(loaded ? { loaded } : {}),
		issues: events.flatMap((event) =>
			event.kind === "issues" ? event.issues : [],
		),
		warnings: events.flatMap((event) =>
			event.kind === "warnings" ? event.warnings : [],
		),
		files: events.flatMap((event) =>
			event.kind === "file"
				? [
						{
							status: event.status,
							path: event.path,
							...(event.reason === undefined ? {} : { reason: event.reason }),
						},
					]
				: [],
		),
		lines: events.filter(
			(event): event is Extract<CodegenEvent, { kind: "line" }> =>
				event.kind === "line",
		),
		valid: events.some((event) => event.kind === "valid"),
	};
}

/** The lines of a report that its screen does not already tell: errors marked, others as they are. */
function otherLines(
	s: Session,
	lines: Report["lines"],
	skip: readonly string[],
): string[] {
	const bad = symbols(s.paint).bad;
	return lines
		.filter((line) => !skip.includes(line.text))
		.flatMap((line) =>
			line.text
				.split("\n")
				.map((text) =>
					line.stream === "err"
						? `${bad} ${s.paint.role("ink", safeText(text))}`
						: s.paint.role("ink", safeText(text)),
				),
		);
}

/** Spreads `count` steps over at most `total` ms, `most` ms each. */
const stepMs = (count: number, most: number, total: number) =>
	count === 0 ? 0 : Math.min(most, total / count);

/**
 * The screen of `check`: the tree of the spec, each declaration ticked as
 * it is drawn (live when the session moves), then the problems with what
 * an unknown name likely meant, then a box with the count and the time.
 */
export async function showCheck(
	s: Session,
	events: readonly CodegenEvent[],
	ms: number,
): Promise<void> {
	const report = reportOf(events);
	const file = report.loaded
		? relative(s.io.cwd, report.loaded.file) || report.loaded.file
		: undefined;
	const spec = report.loaded?.spec;
	const tree = treeOf(spec, report.issues, s.m);
	const count = tree.reduce((n, [, nodes]) => n + nodes.length, 0);
	const per = stepMs(count, 60, 600);
	const rest = [
		...(report.warnings.length > 0
			? ["", ...warningLines(s.paint, s.m, report.warnings)]
			: []),
		...(report.issues.length > 0
			? ["", ...issueLines(s.paint, s.m, report.issues, spec)]
			: []),
		...otherLines(s, report.lines, []),
	];
	if (file !== undefined) {
		print(s, [""]);
		await animate(
			s,
			(tick, at) =>
				indent([
					...treeLines(s.paint, file, tree, {
						revealed:
							at === Number.POSITIVE_INFINITY ? count : Math.floor(at / per),
						tick,
					}),
					...(at === Number.POSITIVE_INFINITY ? rest : []),
				]),
			per * (count + 1),
		);
	} else print(s, ["", ...indent(rest)]);
	if (file !== undefined || report.issues.length > 0) {
		print(s, [
			"",
			...indent(
				checkSummary(s.paint, s.m, report.issues.length, ms, s.columns - 2),
			),
			"",
		]);
	} else print(s, [""]);
}

/** The lines `generate` prints that its box already tells. */
const TOLD = [
	"Everything is up to date.",
	"The generated files are up to date.",
];

/**
 * The screen of `generate`: one file per line (wrote, unchanged, removed,
 * refused, or stale for `--check`) appearing under a layer-block progress
 * bar when the session moves, then a box with the counts and the time.
 */
export async function showGenerate(
	s: Session,
	events: readonly CodegenEvent[],
	ms: number,
): Promise<void> {
	const report = reportOf(events);
	const spec = report.loaded?.spec;
	if (report.issues.length > 0) {
		print(s, [
			"",
			...indent([
				...warningLines(s.paint, s.m, report.warnings),
				...issueLines(s.paint, s.m, report.issues, spec),
				...otherLines(s, report.lines, TOLD),
			]),
			"",
			...indent(
				checkSummary(s.paint, s.m, report.issues.length, ms, s.columns - 2),
			),
			"",
		]);
		return;
	}
	const files = report.files;
	const other = [
		...warningLines(s.paint, s.m, report.warnings),
		...otherLines(s, report.lines, TOLD),
	];
	if (files.length === 0) {
		print(s, ["", ...indent(other), ""]);
		return;
	}
	const per = stepMs(files.length, 120, 900);
	const total = per * files.length;
	print(s, [""]);
	await animate(
		s,
		(tick, at) => {
			if (at === Number.POSITIVE_INFINITY) {
				return indent([
					...fileLines(s.paint, s.m, files),
					...(other.length > 0 ? ["", ...other] : []),
				]);
			}
			const shown = Math.min(files.length, Math.floor(at / per));
			return indent([
				...fileLines(s.paint, s.m, files.slice(0, shown)),
				"",
				progressLine(
					s.paint,
					s.m,
					Math.min(1, at / total),
					shown,
					files.length,
					tick,
				),
			]);
		},
		total + 120,
	);
	print(s, [
		"",
		...indent(generateSummary(s.paint, s.m, files, ms, s.columns - 2)),
		"",
	]);
}

/** What each client of `init --agent` writes, shown next to it in the prompt. */
export const AGENT_HINTS: Readonly<Record<string, string>> = {
	claude: ".mcp.json · CLAUDE.md",
	agents: "AGENTS.md",
	cursor: ".cursor/mcp.json · .cursor/rules/afora.mdc",
	codex: ".codex/config.toml · AGENTS.md",
};

/**
 * Asks which agent `init` sets up, with a select; `undefined` when
 * cancelled. `all`, when given, is the value of a first choice: every one.
 */
export async function chooseAgent(
	s: Session,
	agents: readonly string[],
	all?: string,
): Promise<string | undefined> {
	const rich = await loadRich();
	print(s, [""]);
	const chosen = await rich.select(s.io, {
		paint: s.paint,
		m: s.m,
		title: s.m.whichAgent,
		choices: [
			...(all === undefined
				? []
				: [{ value: all, label: s.m.allAgents, hint: agents.join(" · ") }]),
			...agents.map((agent) => ({
				value: agent,
				label: agent,
				...(AGENT_HINTS[agent] ? { hint: AGENT_HINTS[agent] } : {}),
			})),
		],
	});
	print(s, [""]);
	return chosen;
}

/**
 * The one JSON document of `--json` for a command of a package: its exit
 * code, what plain mode would have printed (`out`, `err`), and, for
 * `check` and `generate`, the file, the problems (with `didYouMean`), the
 * warnings and the files.
 */
export function jsonOf(
	command: string,
	code: number,
	events: readonly CodegenEvent[],
	linesOf?: LinesOf,
): Record<string, unknown> {
	const report = reportOf(events);
	let out = "";
	let err = "";
	for (const event of events) {
		for (const line of linesFor(event, linesOf)) {
			const text = line.raw ? line.text : `${line.text}\n`;
			if (line.stream === "err") err += text;
			else out += text;
		}
	}
	const spec = report.loaded?.spec;
	return {
		command,
		ok: code === 0,
		exitCode: code,
		...(report.loaded ? { file: report.loaded.file } : {}),
		...(report.valid ? { valid: true } : {}),
		...(report.issues.length > 0 || command === "check"
			? {
					issues: report.issues.map((issue) => {
						const guess = didYouMean(issue, spec);
						return { ...issue, ...(guess ? { didYouMean: guess } : {}) };
					}),
				}
			: {}),
		...(report.warnings.length > 0 || command === "check"
			? { warnings: report.warnings }
			: {}),
		...(report.files.length > 0 ? { files: report.files } : {}),
		out,
		err,
	};
}
