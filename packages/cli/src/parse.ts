import { parseArgs } from "node:util";
import { COMMANDS, type Command, commandOf } from "./commands";

/** What the arguments of `afora` ask for. */
export type Parsed =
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
	  };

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
		return { kind: "misuse", message: `Unknown option "${first}".` };
	}
	const command = commandOf(first);
	if (command === undefined) {
		return { kind: "misuse", message: `Unknown command "${first}".` };
	}
	const misuse = (message: string): Parsed => ({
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
		return misuse(error instanceof Error ? error.message : String(error));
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
		// afora-codegen takes the command; afora-mcp is one command.
		forward:
			command.owner === "codegen"
				? [command.name, ...positionals, ...flags]
				: [...positionals, ...flags],
	};
}
