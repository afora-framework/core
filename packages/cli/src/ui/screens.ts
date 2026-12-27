/**
 * The screens of `afora` as lines of text: pure functions of what happened
 * and of the moment (`tick`, `t`), painted by a `Paint`. The colored mode
 * prints their last frame; the interactive terminal redraws them in Ink.
 */
import type { Messages } from "../i18n";
import { closest } from "../suggest";
import { box, mix, type Paint, pad, safeText, width } from "./theme";

/** The frames of the spinner. */
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** How often the spinner turns, in ms. */
export const TICK_MS = 80;

/** A position going 0 → 1 → 0 over `period` ticks. */
const swing = (tick: number, period: number) => {
	const p = (tick % period) / (period / 2);
	return p <= 1 ? p : 2 - p;
};

/** The spinner at `tick`, its color walking the brand gradient and back. */
export const spinner = (paint: Paint, tick: number): string =>
	paint.rgb(
		mix(paint.brand, swing(tick, 24)),
		SPIN[tick % SPIN.length] as string,
	);

/** The pointer of a list, breathing along the brand gradient. */
export const pointer = (paint: Paint, tick: number): string =>
	paint.bold(paint.rgb(mix(paint.brand, swing(tick, 30)), "❯"));

/** The status symbols. */
export const symbols = (paint: Paint) => ({
	ok: paint.role("sage", "✓"),
	bad: paint.role("orange", "✗"),
	warn: paint.role("amber", "!"),
	same: paint.role("muted", "="),
	done: paint.role("sage", "✔"),
	ask: paint.role("teal", "?"),
	hint: paint.role("teal", "➜"),
	wait: paint.role("faint", "·"),
});

const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

/** A bar of layer blocks at `t` (0 to 1): filled cells in the gradient, the leading one rising ▁ → █. */
export function layerBar(paint: Paint, t: number, cells = 28): string {
	const exact = Math.min(1, Math.max(0, t)) * cells;
	let out = "";
	for (let i = 0; i < cells; i++) {
		const color = mix(paint.brand, i / Math.max(1, cells - 1));
		if (i < Math.floor(exact)) out += paint.rgb(color, "█");
		else if (i === Math.floor(exact) && t < 1) {
			const level = Math.max(0, Math.min(7, Math.floor((exact - i) * 8)));
			out += paint.rgb(color, BLOCKS[level] as string);
		} else out += paint.role("faint", "▁");
	}
	return out;
}

/** Lines indented by `n` columns (empty lines stay empty). */
export const indent = (lines: readonly string[], n = 2): string[] =>
	lines.map((line) => (line === "" ? line : `${" ".repeat(n)}${line}`));

// ── help ────────────────────────────────────────────────────────────────────

/** A command of the help: its name, a short synopsis, and the key of its description. */
const HELP_COMMANDS: readonly (readonly [
	string,
	string,
	keyof Messages["command"],
])[] = [
	["check", "[afora.json]", "check"],
	["generate", "[afora.json] [--out dir] [--check]", "generate"],
	["dev", "[afora.json] [--run cmd]", "dev"],
	["extract", "<file.ts>#App", "extract"],
	["schema", "lock|check <file.ts>#App", "schema"],
	["validators", "[afora.json | <file.ts>#App] [--out dir]", "validators"],
	["client", "--from <url | afora.json> [--out dir]", "client"],
	["diagram", "[afora.json] [--view v] [--format f]", "diagram"],
	["init", "[--agent claude|agents|cursor|codex] [--dry-run]", "init"],
	["new", "package <name> --kind k [--dir path]", "new"],
	["mcp", "[--project dir] [--app <file.ts>#App]", "mcp"],
];

const HELP_FLAGS: readonly (readonly [
	string,
	string,
	keyof Messages["flag"],
])[] = [
	["--plain", "", "plain"],
	["--json", "", "json"],
	["--lang", "en|pt", "lang"],
	["--no-motion", "", "noMotion"],
	["--version", "", "version"],
	["--help", "", "help"],
];

/** The help after the banner: usage, the commands and the global flags in two columns. */
export function helpLines(paint: Paint, m: Messages): string[] {
	const left = (name: string, args: string) =>
		`${paint.bold(paint.role("amber", name))}${args ? ` ${paint.role("muted", args)}` : ""}`;
	const column =
		Math.max(
			...[...HELP_COMMANDS, ...HELP_FLAGS].map(([n, a]) => width(left(n, a))),
		) + 3;
	const section = (title: string) => [
		"",
		`  ${paint.bold(paint.role("ink", title))}`,
	];
	return [
		...section(m.usage),
		`    ${paint.role("ink", "afora")} ${paint.role("muted", m.usageArgs)}`,
		...section(m.commands),
		...HELP_COMMANDS.map(
			([name, args, key]) =>
				`    ${pad(left(name, args), column)}${paint.role("ink", m.command[key])}`,
		),
		...section(m.globalFlags),
		...HELP_FLAGS.map(
			([name, args, key]) =>
				`    ${pad(left(name, args), column)}${paint.role("ink", m.flag[key])}`,
		),
		"",
		`  ${paint.role("muted", m.helpFoot)}`,
		"",
	];
}

/** The usage of one command (`afora <command> --help`), painted: the synopsis in amber, the rest muted. */
export function commandHelpLines(paint: Paint, usage: string): string[] {
	return [
		"",
		...usage.split("\n").map((line) => {
			if (line.startsWith("  afora ")) {
				const name = line.slice(2).split(" ")[1] ?? "";
				const head = `afora ${name}`;
				return `  ${paint.bold(paint.role("amber", head))}${paint.role("muted", line.slice(2 + head.length))}`;
			}
			return line === "Usage:"
				? paint.bold(paint.role("ink", line))
				: paint.role("ink", line);
		}),
		"",
	];
}

// ── errors ──────────────────────────────────────────────────────────────────

/** What a misuse says, for the interface. */
export interface MisuseView {
	readonly message: string;
	readonly unknown?: {
		readonly kind: "command" | "flag";
		readonly name: string;
	};
	readonly suggestion?: string;
	readonly command?: string;
}

/** A misuse: `✗ afora: unknown command "chek"`, `➜ did you mean "check"`, and where the commands are. */
export function misuseLines(
	paint: Paint,
	m: Messages,
	misuse: MisuseView,
): string[] {
	const s = symbols(paint);
	const what =
		misuse.unknown === undefined
			? safeText(misuse.message)
			: misuse.unknown.kind === "command"
				? m.unknownCommand(safeText(misuse.unknown.name))
				: m.unknownFlag(safeText(misuse.unknown.name));
	const head = misuse.command ? `afora ${misuse.command}:` : "afora:";
	return [
		"",
		`  ${s.bad} ${paint.bold(paint.role("ink", head))} ${paint.role("ink", what)}`,
		...(misuse.suggestion
			? [
					`    ${s.hint} ${paint.role("muted", `${m.didYouMean} `)}${paint.bold(paint.role("amber", `"${safeText(misuse.suggestion)}"`))}`,
				]
			: []),
		"",
		`  ${paint.role("faint", misuse.command ? `afora ${misuse.command} --help` : m.seeHelp)}`,
		"",
	];
}

// ── check ───────────────────────────────────────────────────────────────────

/** A problem of a spec, as `@afora/codegen` reports it. */
export interface IssueView {
	readonly path: readonly (string | number)[];
	readonly code: string;
	readonly message: string;
}

/** The collections of a spec, in the order of `afora.json`. */
const GROUPS = [
	"properties",
	"blueprints",
	"records",
	"entities",
	"environments",
	"repositories",
	"exceptions",
	"useCases",
	"commands",
	"outputs",
] as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Every name a spec declares, for "did you mean". */
function namesOf(spec: unknown): string[] {
	if (!isObject(spec)) return [];
	return GROUPS.flatMap((group) => {
		const declarations = spec[group];
		return isObject(declarations) ? Object.keys(declarations) : [];
	});
}

/** The first `"quoted"` word of a message. */
function quoted(message: string): string | undefined {
	const start = message.indexOf('"');
	if (start === -1) return undefined;
	const end = message.indexOf('"', start + 1);
	return end === -1 ? undefined : message.slice(start + 1, end);
}

/** The names after `Available: ` in a message, up to its period. */
function available(message: string): string[] {
	const at = message.indexOf("Available: ");
	if (at === -1) return [];
	const rest = message.slice(at + "Available: ".length);
	const end = rest.indexOf(".");
	return (end === -1 ? rest : rest.slice(0, end)).split(", ");
}

/**
 * What an issue of an unknown name likely meant: the name of the spec (or
 * of the list the message gives) nearest to the quoted one.
 */
export function didYouMean(
	issue: IssueView,
	spec: unknown,
): string | undefined {
	if (!issue.code.includes("unknown")) return undefined;
	const word = quoted(issue.message);
	if (word === undefined) return undefined;
	return closest(word, [...namesOf(spec), ...available(issue.message)]);
}

/** A node of the tree of `check`: a declaration of the spec. */
export interface TreeNode {
	readonly group: string;
	readonly name: string;
	readonly detail: string;
	readonly fails: boolean;
}

/** The declarations of a spec, by collection, each marked when an issue is in it. */
export function treeOf(
	spec: unknown,
	issues: readonly IssueView[],
	m: Messages,
): readonly (readonly [string, readonly TreeNode[]])[] {
	if (!isObject(spec)) return [];
	const out: [string, TreeNode[]][] = [];
	for (const group of GROUPS) {
		const declarations = spec[group];
		if (!isObject(declarations)) continue;
		const nodes = Object.entries(declarations).map(([name, value]) => {
			let detail = "";
			if (isObject(value)) {
				if (isObject(value.fields))
					detail = m.fields(Object.keys(value.fields).length);
				else if (typeof value.repository === "string")
					detail = m.uses(value.repository);
				else if (typeof value.entity === "string")
					detail = m.uses(value.entity);
			}
			const fails = issues.some(
				(issue) => issue.path[0] === group && issue.path[1] === name,
			);
			// Names and values come from the spec: their control characters are escaped.
			return { group, name: safeText(name), detail: safeText(detail), fails };
		});
		if (nodes.length > 0) out.push([group, nodes]);
	}
	return out;
}

/** How far the tree of `check` is drawn: nodes before `revealed` are done, the one at it spins. */
export interface TreeState {
	readonly revealed: number;
	readonly tick: number;
}

/** The tree of `check` at a moment. */
export function treeLines(
	paint: Paint,
	file: string,
	tree: readonly (readonly [string, readonly TreeNode[]])[],
	state: TreeState = { revealed: Number.POSITIVE_INFINITY, tick: 0 },
): string[] {
	const s = symbols(paint);
	const all = tree.flatMap(([, nodes]) => nodes);
	const label = Math.max(0, ...all.map((node) => width(node.name))) + 2;
	const lines = [paint.bold(paint.role("ink", safeText(file)))];
	let index = 0;
	tree.forEach(([group, nodes], g) => {
		const lastGroup = g === tree.length - 1;
		lines.push(
			`${paint.role("faint", lastGroup ? "└─ " : "├─ ")}${paint.role("muted", group)}`,
		);
		nodes.forEach((node, n) => {
			const rail = paint.role("faint", lastGroup ? "   " : "│  ");
			const elbow = paint.role("faint", n === nodes.length - 1 ? "└─ " : "├─ ");
			const at = index++;
			const done = at < state.revealed;
			const mark = done
				? node.fails
					? s.bad
					: s.ok
				: at === state.revealed
					? spinner(paint, state.tick)
					: s.wait;
			const name = !done
				? paint.role("muted", node.name)
				: node.fails
					? paint.bold(paint.role("ink", node.name))
					: paint.role("ink", node.name);
			lines.push(
				`${rail}${elbow}${mark} ${pad(name, label)}${paint.role("faint", node.detail)}`,
			);
		});
	});
	return lines;
}

/** The problems of a spec, each with its path, its code and, for an unknown name, what it likely meant. */
export function issueLines(
	paint: Paint,
	m: Messages,
	issues: readonly IssueView[],
	spec: unknown,
): string[] {
	const s = symbols(paint);
	return issues.flatMap((issue) => {
		const guess = didYouMean(issue, spec);
		return [
			`${s.bad} ${paint.bold(paint.role("ink", safeText(issue.path.join(".") || "(root)")))}${paint.role("faint", ":")} ${paint.role("coral", `[${safeText(issue.code)}]`)} ${paint.role("ink", safeText(issue.message))}`,
			...(guess
				? [
						`  ${s.hint} ${paint.role("muted", `${m.didYouMean} `)}${paint.bold(paint.role("amber", `"${safeText(guess)}"`))}`,
					]
				: []),
		];
	});
}

/** The lines of the warnings of a spec: advice, which leaves it valid. */
export function warningLines(
	paint: Paint,
	m: Messages,
	warnings: readonly IssueView[],
): string[] {
	const s = symbols(paint);
	return warnings.map(
		(warning) =>
			`${s.warn} ${paint.role("amber", m.warning)} ${paint.bold(paint.role("ink", safeText(warning.path.join(".") || "(root)")))}${paint.role("faint", ":")} ${paint.role("muted", `[${safeText(warning.code)}]`)} ${paint.role("ink", safeText(warning.message))}`,
	);
}

/** The box that ends `check`: the problems, or that the spec is valid, and the time. */
export function checkSummary(
	paint: Paint,
	m: Messages,
	problems: number,
	ms: number,
	columns?: number,
): string[] {
	const s = symbols(paint);
	const what =
		problems > 0
			? `${s.bad} ${paint.role("ink", m.problems(problems))}`
			: `${s.ok} ${paint.role("ink", m.valid)}`;
	return box(
		paint,
		[`${what} ${paint.role("faint", "·")} ${paint.role("muted", m.took(ms))}`],
		{ ...(columns ? { columns } : {}) },
	);
}

// ── generate ────────────────────────────────────────────────────────────────

/** A file of `generate` and what was done with it. */
export interface FileView {
	readonly status: "wrote" | "unchanged" | "removed" | "refused" | "stale";
	readonly path: string;
	readonly reason?: string;
}

/** One line per file: its status and its path, the reason of a refused one after it. */
export function fileLines(
	paint: Paint,
	m: Messages,
	files: readonly FileView[],
): string[] {
	const s = symbols(paint);
	const status =
		Math.max(...Object.values(m.status).map((word) => width(word))) + 2;
	return files.flatMap((file): string[] => {
		const word = m.status[file.status];
		const line = (
			mark: string,
			role: "ink" | "muted" | "orange",
			path: "ink" | "muted",
		) =>
			`${mark} ${pad(paint.role(role, word), status)}${paint.role(path, safeText(file.path))}`;
		switch (file.status) {
			case "wrote":
				return [line(s.ok, "ink", "ink")];
			case "unchanged":
				return [line(s.same, "muted", "muted")];
			case "removed":
				return [line(paint.role("muted", "−"), "muted", "ink")];
			case "stale":
				return [line(s.bad, "orange", "ink")];
			case "refused":
				return [
					line(s.bad, "orange", "ink"),
					...(file.reason
						? [
								`${" ".repeat(status + 2)}${paint.role("muted", safeText(file.reason))}`,
							]
						: []),
				];
		}
		return [];
	});
}

/** The progress line of `generate`: spinner, the word, the bar and the count. */
export function progressLine(
	paint: Paint,
	m: Messages,
	t: number,
	done: number,
	total: number,
	tick: number,
): string {
	return `${spinner(paint, tick)} ${paint.role("muted", m.writing)}  ${layerBar(paint, t)}  ${paint.role("faint", `${done}/${total}`)}`;
}

/** The box that ends `generate`: how many files of each status, and the time. */
export function generateSummary(
	paint: Paint,
	m: Messages,
	files: readonly FileView[],
	ms: number,
	columns?: number,
): string[] {
	const count = (status: FileView["status"]) =>
		files.filter((file) => file.status === status).length;
	const refused = count("refused");
	const stale = count("stale");
	const parts =
		refused > 0
			? [m.refusedCount(refused), m.nothingWritten]
			: stale > 0
				? [m.staleCount(stale), m.unchangedCount(count("unchanged"))]
				: [
						m.written(count("wrote")),
						m.unchangedCount(count("unchanged")),
						...(count("removed") > 0 ? [m.removedCount(count("removed"))] : []),
					];
	return box(
		paint,
		[
			`${paint.role("ink", parts.join(" · "))}   ${paint.role("muted", m.took(ms))}`,
		],
		{ ...(columns ? { columns } : {}) },
	);
}

// ── steps and next steps (create-afora) ──────────────────────────────────────

/** Steps one under the other: done ones ✓, the current one spinning, the rest waiting. */
export function stepsLines(
	paint: Paint,
	steps: readonly string[],
	done: number,
	tick = 0,
): string[] {
	const s = symbols(paint);
	return steps
		.map((step) => safeText(step))
		.map((step, i) =>
			i < done
				? `${s.ok} ${paint.role("ink", step)}`
				: i === done
					? `${spinner(paint, tick)} ${paint.role("ink", step)}`
					: `${s.wait} ${paint.role("muted", step)}`,
		);
}

/** The box of next steps: numbered commands in amber, under a title. */
export function nextStepsBox(
	paint: Paint,
	m: Messages,
	commands: readonly string[],
	columns?: number,
): string[] {
	return box(
		paint,
		commands.map(
			(command, i) =>
				`${paint.role("muted", String(i + 1))}  ${paint.role("amber", safeText(command))}`,
		),
		{ title: m.nextSteps, ...(columns ? { columns } : {}) },
	);
}
