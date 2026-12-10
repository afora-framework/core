import { spawnSync } from "node:child_process";

/** A readable terminal stream, as Ink takes it. */
export interface InStream {
	readonly isTTY?: boolean;
}

/** A writable terminal stream, as Ink takes it. */
export interface OutStream {
	readonly isTTY?: boolean;
	readonly columns?: number;
	write(text: string): unknown;
}

/** The streams of a terminal. */
export interface Terminal {
	readonly stdin: InStream;
	readonly stdout: OutStream;
	readonly stderr?: OutStream;
}

/**
 * Where `afora` writes and what it knows of the terminal. Everything
 * `afora` itself prints (usage, versions, its own errors, the interface of a
 * terminal) goes through one `Io`, so a test gives a fake one. In plain
 * mode the commands it delegates to (`@afora/codegen`, `@afora/mcp`) write
 * to the process as their own binaries do, so their output is the same
 * byte for byte.
 */
export interface Io {
	/** Writes `text` to standard output, as given (no newline added). */
	readonly out: (text: string) => void;
	/** Writes `text` to standard error, as given (no newline added). */
	readonly err: (text: string) => void;
	/**
	 * The environment: `NO_COLOR`, `TERM`, `CI`, `AFORA_LANG`... Without it
	 * the output is plain and English, as a script that calls `run` expects.
	 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Whether standard output is a terminal. */
	readonly isTTY: boolean;
	/**
	 * Whether standard error is a terminal: what `afora` writes there is
	 * painted only then, so `2> file` gets no escape codes. Not a terminal
	 * when left out.
	 */
	readonly isErrTTY?: boolean;
	/** The directory of the project: the current directory. */
	readonly cwd: string;
	/**
	 * The streams of the terminal, for the interactive screens (Ink): rich
	 * mode needs them, with `stdin.isTTY`. Without them a run is never rich.
	 */
	readonly terminal?: Terminal;
	/** The width of the terminal, in columns (0 or missing: unknown, `COLUMNS` then 80). */
	readonly columns?: number;
	/** The height of the terminal, in rows (0 or missing: unknown). A moving screen taller than it is drawn once. */
	readonly rows?: number;
	/** The language of the machine, asked only when the flags and the environment do not say one. */
	readonly locale?: () => string | undefined;
}

/** The language of the machine: on macOS the first system language (`AppleLanguages`), else what Intl reports. */
function machineLocale(): string | undefined {
	if (process.platform === "darwin") {
		try {
			const read = spawnSync("defaults", ["read", "-g", "AppleLanguages"], {
				encoding: "utf8",
				timeout: 500,
			});
			// The output is a list, ( "pt-BR", "en-US" ): its first entry.
			const first = (read.stdout ?? "")
				.split(",")[0]
				?.replaceAll("(", "")
				.replaceAll('"', "")
				.trim();
			if (first) return first;
		} catch {
			// Without defaults, Intl answers.
		}
	}
	return Intl.DateTimeFormat().resolvedOptions().locale;
}

/** The `Io` of the running process. Its streams are read only when an interface needs them. */
export function processIo(): Io {
	return {
		out: (text) => void process.stdout.write(text),
		err: (text) => void process.stderr.write(text),
		env: process.env,
		isTTY: process.stdout.isTTY === true,
		isErrTTY: process.stderr.isTTY === true,
		cwd: process.cwd(),
		terminal: {
			get stdin() {
				return process.stdin;
			},
			stdout: process.stdout,
			stderr: process.stderr,
		},
		columns: process.stdout.columns,
		rows: process.stdout.rows,
		locale: machineLocale,
	};
}
