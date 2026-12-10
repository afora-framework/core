/**
 * Where `afora` writes and what it knows of the terminal. Everything
 * `afora` itself prints (usage, versions, its own errors) goes through one
 * `Io`, so a test gives a fake one and the interface of a terminal can take
 * its place. The commands it delegates to (`@afora/codegen`, `@afora/mcp`)
 * write to the process as their own binaries do, so their output is the
 * same byte for byte.
 */
export interface Io {
	/** Writes `text` to standard output, as given (no newline added). */
	readonly out: (text: string) => void;
	/** Writes `text` to standard error, as given (no newline added). */
	readonly err: (text: string) => void;
	/** The environment: `NO_COLOR`, `TERM`, `CI`... */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Whether standard output is a terminal. */
	readonly isTTY: boolean;
	/** The directory of the project: the current directory. */
	readonly cwd: string;
}

/** The `Io` of the running process. */
export function processIo(): Io {
	return {
		out: (text) => void process.stdout.write(text),
		err: (text) => void process.stderr.write(text),
		env: process.env,
		isTTY: process.stdout.isTTY === true,
		cwd: process.cwd(),
	};
}
