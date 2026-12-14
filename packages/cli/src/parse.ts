import { parseArgs } from "node:util";
import { COMMANDS, type Command, commandOf } from "./commands";
import { LANGUAGES, type Language } from "./i18n";
import { closest } from "./suggest";

/** The global flags, which every command takes, before or after its name. */
export interface Globals {
	/** `--plain`: the output of `afora-codegen`, without color. */
	readonly plain: boolean;
	/** `--json`: one JSON document on standard output. */
	readonly json: boolean;
	/** `--no-motion`: the last frame of each screen, at once. */
	readonly motion: boolean;
	/** `--lang en|pt`: the language of the interface. */
	readonly lang?: Language;
}

/** What the arguments of `afora` ask for, the global flags aside. */
export type Request =
	/** The usage: of every command, or of one. */
	| { readonly kind: "help"; readonly command?: string }
	| { readonly kind: "version" }
	/** A command, with the arguments its package takes. */
	| {
			readonly kind: "run";
			readonly command: Command;
			readonly forward: readonly string[];
	  }
	/** A command used wrongly: exit `2`. */
	| {
			readonly kind: "misuse";
			readonly message: string;
			readonly command?: string;
			/** The command, or the flag, that was likely meant. */
			readonly suggestion?: string;
			/** What is unknown: a command or a flag (the interface words it). */
			readonly unknown?: {
				readonly kind: "command" | "flag";
				readonly name: string;
			};
	  };

/** What the arguments of `afora` ask for, with the global flags. */
export type Parsed = Request & { readonly globals: Globals };

/** The global flags, in the order of the usage. */
export const GLOBAL_FLAGS = [
	"--plain",
	"--json",
	"--lang",
	"--no-motion",
] as const;

/**
 * Takes the global flags out of `argv`, wherever they are (not after `--`):
 * `--plain`, `--json`, `--no-motion` and `--lang en|pt` (or `--lang=pt`).
 * A `--lang` without a known language is a misuse.
 */
export function takeGlobals(argv: readonly string[]):
	| { readonly globals: Globals; readonly rest: string[] }
	| {
			readonly misuse: string;
			readonly globals: Globals;
			readonly rest: string[];
	  } {
	let plain = false;
	let json = false;
	let motion = true;
	let lang: string | undefined;
	let given = false;
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === "--") {
			rest.push(...argv.slice(i));
			break;
		}
		if (arg === "--plain") plain = true;
		else if (arg === "--json") json = true;
		else if (arg === "--no-motion") motion = false;
		else if (arg === "--lang") {
			given = true;
			// A flag after --lang is not its value: the value is missing.
			const next = argv[i + 1];
			if (next !== undefined && !next.startsWith("-")) lang = argv[++i];
		} else if (arg.startsWith("--lang=")) {
			given = true;
			lang = arg.slice("--lang=".length);
		} else rest.push(arg);
	}
	if (given && !LANGUAGES.includes(lang as Language)) {
		// The other flags still count, so the misuse is told in the mode asked for.
		return {
			misuse: `--lang takes ${LANGUAGES.join(" or ")}${lang === undefined ? "" : `, not "${lang}"`}.`,
			globals: { plain, json, motion },
			rest,
		};
	}
	return {
		globals: {
			plain,
			json,
			motion,
			...(lang === undefined ? {} : { lang: lang as Language }),
		},
		rest,
	};
}

/** The flag named in a message of `parseArgs` (`Unknown option '--bogus'`). */
function unknownFlagOf(message: string): string | undefined {
	const start = message.indexOf("'--");
	if (!message.startsWith("Unknown option") || start === -1) return undefined;
	const end = message.indexOf("'", start + 1);
	return end === -1 ? undefined : message.slice(start + 1, end);
}

const HELP = new Set(["--help", "-h", "help"]);
const VERSION = new Set(["--version", "-v"]);

/**
 * Parses the arguments of `afora` once, with `parseArgs` of `node:util`, by
 * the flags of each command: an unknown command, an unknown flag, a flag
 * without its value or a wrong number of arguments is a misuse. A command
 * is given to its package as `<command> <arguments> <flags>` (`mcp` without
 * `<command>`, as `afora-mcp` takes it), each flag as `--name value` (or
 * `--name`), in the order written.
 */
export function parse(argv: readonly string[]): Parsed {
	const taken = takeGlobals(argv);
	if ("misuse" in taken) {
		const command = commandOf(taken.rest[0] ?? "");
		return {
			kind: "misuse",
			message: taken.misuse,
			...(command ? { command: command.name } : {}),
			globals: taken.globals,
		};
	}
	return { ...parseCommand(taken.rest), globals: taken.globals };
}

/** `parse`, once the global flags are taken out. */
function parseCommand(argv: readonly string[]): Request {
	const [first, ...rest] = argv;
	if (first === undefined) return { kind: "help" };
	if (HELP.has(first)) {
		const target = rest[0];
		if (target === undefined) return { kind: "help" };
		if (rest.length === 1 && commandOf(target)) {
			return { kind: "help", command: target };
		}
		return {
			kind: "misuse",
			message: `help takes the name of a command: ${COMMANDS.map((command) => command.name).join(", ")}.`,
		};
	}
	if (VERSION.has(first)) {
		return rest.length === 0
			? { kind: "version" }
			: { kind: "misuse", message: `${first} takes no arguments.` };
	}
	if (first.startsWith("-")) {
		const suggestion = closest(first, [...GLOBAL_FLAGS, "--help", "--version"]);
		return {
			kind: "misuse",
			message: `Unknown option "${first}".`,
			unknown: { kind: "flag", name: first },
			...(suggestion ? { suggestion } : {}),
		};
	}
	const command = commandOf(first);
	if (command === undefined) {
		const suggestion = closest(
			first,
			COMMANDS.map((known) => known.name),
		);
		return {
			kind: "misuse",
			message: `Unknown command "${first}".`,
			unknown: { kind: "command", name: first },
			...(suggestion ? { suggestion } : {}),
		};
	}
	const misuse = (message: string): Request => ({
		kind: "misuse",
		message,
		command: command.name,
	});
	let parsed: ReturnType<typeof parseArgs>;
	try {
		parsed = parseArgs({
			args: rest,
			options: { ...command.flags, help: { type: "boolean", short: "h" } },
			strict: true,
			allowPositionals: true,
			tokens: true,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const flag = unknownFlagOf(message);
		const suggestion =
			flag === undefined
				? undefined
				: closest(flag, [
						...Object.keys(command.flags).map((name) => `--${name}`),
						...GLOBAL_FLAGS,
						"--help",
					]);
		return {
			kind: "misuse",
			message,
			command: command.name,
			...(flag ? { unknown: { kind: "flag" as const, name: flag } } : {}),
			...(suggestion ? { suggestion } : {}),
		};
	}
	if (parsed.values.help === true) {
		return { kind: "help", command: command.name };
	}
	const { positionals } = parsed;
	const [min, max] = command.args;
	if (positionals.length < min || positionals.length > max) {
		return misuse(
			positionals.length > max
				? `${command.name} takes ${max === 0 ? "no argument" : `at most ${max} argument${max === 1 ? "" : "s"}`}, not ${positionals.slice(max).join(" ")}.`
				: `${command.name} needs ${min === 1 ? "an argument" : `${min} arguments`}.`,
		);
	}
	const flags: string[] = [];
	const names = new Set<string>();
	for (const token of parsed.tokens ?? []) {
		if (token.kind !== "option") continue;
		names.add(token.name);
		flags.push(`--${token.name}`);
		if (token.value !== undefined) flags.push(token.value);
	}
	if (command.sub) {
		const sub = positionals[0] as string;
		if (!command.sub.includes(sub)) {
			return misuse(
				`${command.name} takes ${command.sub.join(" or ")}, not "${sub}".`,
			);
		}
		const allowed = command.subFlags?.[sub];
		const wrong = [...names].filter((name) => !allowed?.includes(name));
		if (allowed && wrong.length > 0) {
			return misuse(
				`${command.name} ${sub} does not take ${wrong.map((name) => `--${name}`).join(", ")}.`,
			);
		}
	}
	return {
		kind: "run",
		command,
		// afora-codegen and afora itself take the command; afora-mcp is one command.
		forward:
			command.owner === "mcp"
				? [...positionals, ...flags]
				: [command.name, ...positionals, ...flags],
	};
}
