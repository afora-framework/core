import { format } from "node:util";
import type { CodegenEvent, Reporter } from "@afora/codegen/cli";
import type { Owner } from "./commands";
import { askAgent, installFor, takeInstall } from "./init";
import { type Spawn, spawnPackageManager } from "./install";
import {
	jsonOf,
	type LinesOf,
	showCheck,
	showGenerate,
	showHelp,
	showMisuse,
	showVersion,
	statusReporter,
} from "./interface";
import { type Io, processIo } from "./io";
import { parse } from "./parse";
import { type Session, sessionOf } from "./ui/session";
import { withoutHidden } from "./ui/theme";
import { USAGE, usageOf } from "./usage";
import { ownManifest, versionReport } from "./version";

/** The `main(argv)` a package exports from its `./cli` entry. */
export interface PackageCli {
	main(
		argv: string[],
		options?: {
			readonly bin?: string;
			readonly reporter?: Reporter;
			readonly confirm?: (question: string) => Promise<boolean>;
		},
	): Promise<number>;
	/** The lines plain mode prints for an event (`@afora/codegen`). */
	readonly linesOf?: LinesOf;
	/** The clients `init --agent` sets up (`@afora/codegen`). */
	readonly AGENTS?: readonly string[];
	/** The clients the files of a directory tell (`@afora/codegen`). */
	readonly detectAgents?: (root: string) => Promise<readonly string[]>;
	/** Whether `init` starts, or started, the project of a directory (`@afora/codegen`). */
	readonly isStartedByInit?: (root: string) => Promise<boolean>;
}

/** How `afora` loads the package that runs a command; a test replaces it. */
export type LoadCli = (owner: Exclude<Owner, "cli">) => Promise<PackageCli>;

const PACKAGES: Readonly<Record<Exclude<Owner, "cli">, string>> = {
	codegen: "@afora/codegen",
	mcp: "@afora/mcp",
};

/**
 * The `./cli` entry of `@afora/mcp`, an optional peer. A specifier held in a
 * variable, so that neither the type check nor the declaration build of this
 * package needs `@afora/mcp` (or its built types) to be there: its `main`
 * is typed by `PackageCli`, and a project without it gets the message of
 * `run`.
 */
const MCP_CLI: string = "@afora/mcp/cli";

/** Imports the `./cli` entry of the package that owns a command. */
export const loadCli: LoadCli = (owner) =>
	owner === "codegen"
		? import("@afora/codegen/cli")
		: (import(MCP_CLI) as Promise<PackageCli>);

/** The package name of a module specifier: `@scope/name` or `name`. */
const packageOf = (specifier: string): string =>
	specifier
		.split("/")
		.slice(0, specifier.startsWith("@") ? 2 : 1)
		.join("/");

/**
 * The package whose manifest `message` names after ` in `
 * (`... in <p>/node_modules/@afora/core/package.json imported from ...`):
 * the segments after the last `node_modules` of that path, one or two for a
 * scoped name. Plain string work, so a long message costs one pass.
 */
function manifestPackageOf(message: string): string | undefined {
	const start = message.indexOf(" in ");
	if (start === -1) return undefined;
	const end = message.indexOf("package.json", start);
	if (end === -1) return undefined;
	const parts = message
		.slice(start + 4, end)
		.split(/[\\/]/)
		.filter((part) => part !== "");
	const at = parts.lastIndexOf("node_modules");
	if (at === -1) return undefined;
	const first = parts[at + 1];
	if (first === undefined) return undefined;
	if (!first.startsWith("@"))
		return parts.length === at + 2 ? first : undefined;
	const second = parts[at + 2];
	return second !== undefined && parts.length === at + 3
		? `${first}/${second}`
		: undefined;
}

/** Why a package could not be loaded, as `missingPackageOf` tells it. */
type MissingReason =
	/** Not installed. */
	| "missing"
	/** Installed, without the subpath imported from it: too old. */
	| "old"
	/** Not found as imported, which Bun also says of a subpath an old version lacks. */
	| "missing-or-old";

/**
 * The package that could not be loaded, when `error` says that one is not
 * installed or does not export what is imported (an older version):
 * `@afora/codegen` itself, or a package it imports, such as its peers
 * `@afora/core` and `typebox`. `undefined` for any other error.
 *
 * A subpath that is not exported names its package in the path of its
 * manifest (`... in <p>/node_modules/@afora/core/package.json imported from
 * <p>/node_modules/@afora/codegen/...`): that package, not the importer, is
 * the one to update.
 */
export function missingPackageOf(
	error: unknown,
	owner: string,
): { readonly name: string; readonly reason: MissingReason } | undefined {
	const code = (error as { code?: unknown } | null)?.code;
	const message = error instanceof Error ? error.message : String(error);
	if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
		const name = manifestPackageOf(message);
		return name === undefined ? undefined : { name, reason: "old" };
	}
	const named = /cannot find (?:package|module) ['"]([^'"]+)['"]/i.exec(
		message,
	);
	if (
		!named &&
		code !== "ERR_MODULE_NOT_FOUND" &&
		code !== "MODULE_NOT_FOUND"
	) {
		return undefined;
	}
	const specifier = named?.[1];
	if (
		specifier === undefined ||
		specifier.startsWith(".") ||
		specifier.startsWith("/")
	) {
		return undefined;
	}
	const name = packageOf(specifier);
	// The owner itself is imported by its ./cli entry, which every version
	// that afora can run has; a package it imports may be there, but older.
	return { name, reason: name === owner ? "missing" : "missing-or-old" };
}

/**
 * The version to install of `name`: the version of `afora` for a package
 * of afora (they are released together), the range `@afora/cli` takes as a
 * peer for another one when it is safe on a command line, else none.
 */
function installSpecOf(name: string): string {
	const manifest = ownManifest() as {
		version?: string;
		peerDependencies?: Record<string, string>;
	};
	if (name.startsWith("@afora/") && manifest.version) {
		return `${name}@${manifest.version}`;
	}
	const range = manifest.peerDependencies?.[name];
	return range && /^[\w.^~-]+$/.test(range) ? `${name}@${range}` : name;
}

/**
 * Runs `afora` with `argv` (the arguments after the binary); gives the exit
 * code: `0` success, `1` failure, `2` a command used wrongly. `afora` parses
 * the arguments and hands each command to the package that owns it, as
 * `main(argv)` of its `./cli` entry: `@afora/codegen` for every command but
 * `mcp`, and `@afora/mcp` (an optional peer) for `mcp`. Only `init` installs
 * packages, with `spawn` (not with `--no-install` or `--dry-run`); nothing
 * runs `npx` or `bunx`, or looks for a command of afora on the `PATH`.
 */
export async function run(
	argv: readonly string[],
	given: Io = processIo(),
	load: LoadCli = loadCli,
	spawn: Spawn = spawnPackageManager,
): Promise<number> {
	// Whatever a package or a spec has in its texts, no command prints it raw.
	const io: Io = {
		...given,
		out: (text) => given.out(withoutHidden(text)),
		err: (text) => given.err(withoutHidden(text)),
	};
	const parsed = parse(argv);
	const s = sessionOf(io, {
		...parsed.globals,
		...(parsed.kind === "run" ? { command: parsed.command.name } : {}),
	});
	const mode = s.display.mode;
	const json = (document: Record<string, unknown>) =>
		io.out(`${JSON.stringify(document, null, 2)}\n`);
	if (parsed.kind === "help") {
		const usage = parsed.command ? usageOf(parsed.command) : USAGE;
		if (mode === "json") {
			json({
				command: "help",
				ok: true,
				exitCode: 0,
				...(parsed.command ? { of: parsed.command } : {}),
				usage,
			});
		} else if (mode === "plain") io.out(`${usage}\n`);
		else
			await showHelp(
				s,
				ownManifest().version,
				parsed.command ? usage : undefined,
			);
		return 0;
	}
	if (parsed.kind === "version") {
		const report = versionReport(io.cwd);
		if (mode === "json") {
			json({
				command: "version",
				ok: true,
				exitCode: 0,
				packages: report.packages,
				...(report.warning ? { warning: report.warning } : {}),
			});
		} else if (mode === "plain") {
			io.out(`${report.lines.join("\n")}\n`);
			if (report.warning) io.err(`warning: ${report.warning}\n`);
		} else showVersion(s, report);
		return 0;
	}
	if (parsed.kind === "misuse") {
		if (mode === "json") {
			json({
				...(parsed.command ? { command: parsed.command } : {}),
				ok: false,
				exitCode: 2,
				error: parsed.message,
				...(parsed.suggestion ? { didYouMean: parsed.suggestion } : {}),
			});
		} else if (mode === "plain") {
			io.err(
				`${parsed.message}\n\n${parsed.command ? usageOf(parsed.command) : USAGE}\n`,
			);
		} else showMisuse(s, parsed);
		return 2;
	}
	const owner = parsed.command.owner;
	if (owner === "cli") return runOwn(s, parsed.command.name, parsed.forward);
	const pkg = PACKAGES[owner];
	let cli: PackageCli;
	try {
		cli = await load(owner);
	} catch (error) {
		const missing = missingPackageOf(error, pkg);
		if (missing === undefined) throw error;
		const spec = installSpecOf(missing.name);
		// The peers of the afora packages are dependencies of the project.
		const dev = missing.name === pkg || missing.name === "@afora/mcp";
		const own = missing.name === pkg;
		const what =
			missing.reason === "missing"
				? own
					? `${pkg}, which is not installed`
					: `${missing.name}, which ${pkg} imports and is not installed`
				: missing.reason === "old"
					? own
						? `a newer ${pkg}: the one installed has no ./cli entry`
						: `a newer ${missing.name}: the one installed is too old for ${pkg}`
					: `${missing.name}, which ${pkg} imports and is missing or too old`;
		const message = `afora ${parsed.command.name} needs ${what}. Install it in the project:\n  bun add${dev ? " -d" : ""} ${spec}\n  (or: npm install${dev ? " -D" : ""} ${spec})`;
		if (mode === "json") {
			json({
				command: parsed.command.name,
				ok: false,
				exitCode: 1,
				error: message,
			});
		} else io.err(`${message}\n`);
		return 1;
	}
	if (parsed.command.owner !== "codegen") return cli.main([...parsed.forward]);
	const forward = [...parsed.forward];
	return parsed.command.name === "init"
		? runInit(s, forward, cli, spawn)
		: runCodegen(s, parsed.command.name, forward, cli);
}

/** Runs a command `afora` owns itself: `new package`, `models check`, `dev` and `rag index`. */
async function runOwn(
	s: Session,
	command: string,
	forward: readonly string[],
): Promise<number> {
	if (command === "models") {
		const { modelsCheck } = await import("./models");
		return modelsCheck(s, forward);
	}
	if (command === "new") {
		const { newPackage } = await import("./new-package");
		return newPackage(s, forward);
	}
	if (command === "dev") {
		const { dev } = await import("./dev");
		return dev(s, forward);
	}
	if (command === "rag") {
		const { ragIndex } = await import("./rag");
		return ragIndex(s, forward);
	}
	throw new Error(`afora has no command ${command} of its own.`);
}

/** The console methods that print to standard output. */
const CONSOLE_OUT = ["log", "info", "debug", "dir", "table"] as const;

/**
 * Sends what is written to standard output (`process.stdout` and the
 * console) to standard error of `s`. `write` prints to the real standard
 * output; `restore` puts both back.
 */
function redirectStdout(s: Session): {
	readonly write: (text: string) => void;
	readonly restore: () => void;
} {
	const stdout = process.stdout;
	const write = stdout.write;
	const saved = CONSOLE_OUT.map((name) => [name, console[name]] as const);
	const toErr = (chunk: unknown) =>
		s.io.err(
			typeof chunk === "string"
				? chunk
				: new TextDecoder().decode(chunk as Uint8Array),
		);
	stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
		toErr(chunk);
		const done = rest.find((arg) => typeof arg === "function");
		if (typeof done === "function") done();
		return true;
	}) as typeof stdout.write;
	for (const name of CONSOLE_OUT) {
		console[name] = (...args: unknown[]) => toErr(`${format(...args)}\n`);
	}
	return {
		write: (text) => void write.call(stdout, withoutHidden(text)),
		restore: () => {
			stdout.write = write;
			for (const [name, method] of saved) console[name] = method;
		},
	};
}

/**
 * Runs `init`: asks for the agent in a terminal when the project does not
 * tell it, has `@afora/codegen` write the files, then installs the packages
 * the project lacks. Files that are refused install nothing.
 */
async function runInit(
	s: Session,
	forward: string[],
	cli: PackageCli,
	spawn: Spawn,
): Promise<number> {
	const { mode } = s.display;
	const install = takeInstall(forward);
	if (mode === "rich" && !(await askAgent(s, forward, cli))) return 2;
	const options = {
		dryRun: forward.includes("--dry-run"),
		quiet: mode === "json",
		// Asked before the files are written.
		started: (await cli.isStartedByInit?.(s.io.cwd)) === true,
		specOf: installSpecOf,
		spawn,
		tell: (line: string) => {
			if (mode !== "json") s.io.out(`${line}\n`);
		},
	};
	if (!install) return runCodegen(s, "init", forward, cli);
	return runCodegen(s, "init", forward, cli, async () => {
		const report = await installFor(s, options);
		if (report.error !== undefined && mode !== "json") {
			s.io.err(`${report.error}\n`);
		}
		return {
			code: report.status === "failed" ? 1 : 0,
			fields: { install: report },
		};
	});
}

/** What runs after a command that succeeded: its exit code, and what `--json` tells of it. */
type After = () => Promise<{
	readonly code: number;
	readonly fields: Record<string, unknown>;
}>;

/**
 * Runs a command of `@afora/codegen` in the mode of the session: plain
 * leaves the printing to the package, as `afora-codegen` does; json
 * collects what it reports into one document; color and rich show `check`
 * and `generate` as screens, and color the status lines of the others.
 * `after` runs when the command succeeds, and its exit code is then the one
 * given.
 */
async function runCodegen(
	s: Session,
	command: string,
	forward: string[],
	cli: PackageCli,
	after?: After,
): Promise<number> {
	const mode = s.display.mode;
	const finish = async (code: number) =>
		code === 0 && after ? (await after()).code : code;
	if (mode === "plain")
		return finish(await cli.main(forward, { bin: "afora" }));
	const events: CodegenEvent[] = [];
	const collect: Reporter = (event) => void events.push(event);
	if (mode === "json") {
		// The project code a command imports may print, even after the
		// command is done (a timer): what it writes to standard output goes to
		// standard error for as long as the process runs, so standard output
		// holds the one document. An Io of its own (a test) gets it back.
		const redirect = redirectStdout(s);
		const own = s.io.terminal?.stdout === process.stdout;
		let code: number;
		let fields: Record<string, unknown> = {};
		try {
			code = await cli.main(forward, { bin: "afora", reporter: collect });
			if (code === 0 && after) ({ code, fields } = await after());
		} catch (error) {
			redirect.restore();
			throw error;
		}
		const document = `${JSON.stringify({ ...jsonOf(command, code, events, cli.linesOf), ...fields }, null, 2)}\n`;
		if (own) redirect.write(document);
		else {
			redirect.restore();
			s.io.out(document);
		}
		return code;
	}
	if (command === "check" || command === "generate") {
		const started = performance.now();
		const code = await cli.main(forward, { bin: "afora", reporter: collect });
		const ms = Math.round(performance.now() - started);
		if (command === "check") await showCheck(s, events, ms);
		else await showGenerate(s, events, ms);
		return code;
	}
	return finish(
		await cli.main(forward, {
			bin: "afora",
			reporter: statusReporter(s, cli.linesOf),
			...(mode === "rich" ? { confirm: (question) => ask(question) } : {}),
		}),
	);
}

/** Asks a yes or no question at the terminal; anything but a yes is a no. */
async function ask(question: string): Promise<boolean> {
	const { createInterface } = await import("node:readline/promises");
	const lines = createInterface({
		input: process.stdin,
		output: process.stderr,
	});
	try {
		return /^(y|yes|s|sim)$/i.test(
			(await lines.question(`${question} [y/N] `)).trim(),
		);
	} finally {
		lines.close();
	}
}
