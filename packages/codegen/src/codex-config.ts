/**
 * The MCP entry of `init` in a Codex `config.toml`. The file is the user's,
 * so it is edited as text: what init does not own keeps its bytes (keys,
 * comments, layout). There is no TOML parser on every runtime the package
 * supports, and none keeps comments, so this reads only what it needs: where
 * each statement starts and ends, the keys and the tables. What it cannot
 * read, or cannot extend safely, is refused.
 */

/** A stdio server of an MCP client. */
export interface McpServer {
	readonly command: string;
	readonly args: readonly string[];
}

/** One `[table]`, `[[array of tables]]` or `key = value` of a TOML text. */
type Statement =
	| {
			readonly kind: "table" | "array";
			readonly path: readonly string[];
			/** The end of its line, the line break included. */
			readonly next: number;
	  }
	| {
			readonly kind: "pair";
			/** The table it is in, then its own key. */
			readonly path: readonly string[];
			/** How many segments of `path` are its own key. */
			readonly own: number;
			/** Its value is `text.slice(from, to)`, without a trailing comment. */
			readonly from: number;
			readonly to: number;
	  };

/** Thrown for a text that cannot be read; `withCodexServer` refuses it. */
class Unreadable extends Error {}

const UNREADABLE = "is not TOML init can read; fix it, then run init again";

/** Reads `text` statement by statement, in one pass. */
class Scanner {
	private at: number;

	constructor(private readonly text: string) {
		this.at = text.startsWith("\uFEFF") ? 1 : 0;
	}

	statements(): Statement[] {
		const found: Statement[] = [];
		let table: readonly string[] = [];
		for (;;) {
			this.blank();
			if (this.at >= this.text.length) return found;
			if (this.text[this.at] === "[") {
				const array = this.text.startsWith("[[", this.at);
				this.at += array ? 2 : 1;
				table = this.key();
				this.expect(array ? "]]" : "]");
				this.endOfLine();
				found.push({
					kind: array ? "array" : "table",
					path: table,
					next: this.at,
				});
				continue;
			}
			const key = this.key();
			this.expect("=");
			this.spaces();
			const from = this.at;
			const to = this.value();
			this.endOfLine();
			found.push({
				kind: "pair",
				path: [...table, ...key],
				own: key.length,
				from,
				to,
			});
		}
	}

	private spaces(): void {
		while (this.text[this.at] === " " || this.text[this.at] === "\t") this.at++;
	}

	/** Skips a comment, up to its line break. */
	private comment(): void {
		if (this.text[this.at] !== "#") return;
		const end = this.text.indexOf("\n", this.at);
		this.at = end === -1 ? this.text.length : end;
	}

	/** Skips spaces, line breaks and comments. */
	private blank(): void {
		for (;;) {
			const char = this.text[this.at];
			if (char === " " || char === "\t" || char === "\r" || char === "\n") {
				this.at++;
			} else if (char === "#") this.comment();
			else return;
		}
	}

	private expect(token: string): void {
		this.spaces();
		if (!this.text.startsWith(token, this.at)) throw new Unreadable();
		this.at += token.length;
	}

	/** Nothing but a comment is left on the line; moves past its break. */
	private endOfLine(): void {
		this.spaces();
		this.comment();
		if (this.at >= this.text.length) return;
		if (this.text.startsWith("\r\n", this.at)) this.at += 2;
		else if (this.text[this.at] === "\n") this.at++;
		else throw new Unreadable();
	}

	/** A dotted key: bare or quoted segments. */
	private key(): string[] {
		const path: string[] = [];
		for (;;) {
			this.spaces();
			const char = this.text[this.at];
			if (char === '"' || char === "'") {
				const from = this.at;
				this.string();
				path.push(stringOf(this.text.slice(from, this.at)));
			} else {
				const from = this.at;
				while (/[A-Za-z0-9_-]/.test(this.text[this.at] ?? "")) this.at++;
				if (this.at === from) throw new Unreadable();
				path.push(this.text.slice(from, this.at));
			}
			this.spaces();
			if (this.text[this.at] !== ".") return path;
			this.at++;
		}
	}

	/** Moves past a string, of one line or of several. */
	private string(): void {
		const quote = this.text[this.at] as string;
		const long = this.text.startsWith(quote.repeat(3), this.at);
		const close = long ? quote.repeat(3) : quote;
		this.at += close.length;
		for (; this.at < this.text.length; this.at++) {
			const char = this.text[this.at];
			if (char === "\\" && quote === '"') this.at++;
			else if (char === "\n" && !long) break;
			else if (this.text.startsWith(close, this.at)) {
				this.at += close.length;
				// A long string may end in one or two quotes of its own.
				for (let i = 0; long && i < 2 && this.text[this.at] === quote; i++) {
					this.at++;
				}
				return;
			}
		}
		throw new Unreadable();
	}

	/** Moves past a value; gives where it ends, the spaces after it left out. */
	private value(): number {
		const from = this.at;
		const open: string[] = [];
		let end = from;
		while (this.at < this.text.length) {
			const char = this.text[this.at] as string;
			if (char === '"' || char === "'") {
				this.string();
				end = this.at;
				continue;
			}
			if (char === "#") {
				if (open.length === 0) break;
				this.comment();
				continue;
			}
			if (char === "\n" || char === "\r") {
				if (open.length === 0) break;
				this.at++;
				continue;
			}
			if (char === "[") open.push("]");
			else if (char === "{") open.push("}");
			else if ((char === "]" || char === "}") && open.pop() !== char) {
				throw new Unreadable();
			}
			this.at++;
			if (char !== " " && char !== "\t") end = this.at;
		}
		if (open.length > 0 || end === from) throw new Unreadable();
		return end;
	}
}

/** The value of a one-line TOML string; its escapes are those of JSON, or it is refused. */
function stringOf(source: string): string {
	if (source.startsWith('"""') || source.startsWith("'''")) {
		throw new Unreadable();
	}
	if (source.startsWith("'")) return source.slice(1, -1);
	try {
		return JSON.parse(source) as string;
	} catch {
		throw new Unreadable();
	}
}

/** One string of an array, with the comma, the spaces and the comments around it. */
const ITEM =
	/^(?:\s|#[^\n]*\n)*("(?:[^"\\\n]|\\.)*"|'[^'\n]*')(?:\s|#[^\n]*\n)*/;
const END = /^(?:\s|#[^\n]*\n)*$/;

/** The strings of an array of strings; `undefined` for any other value. */
function stringsOf(source: string): string[] | undefined {
	if (!source.startsWith("[")) return undefined;
	const items: string[] = [];
	let rest = source.slice(1, -1);
	while (!END.test(rest)) {
		const item = ITEM.exec(rest);
		if (!item) return undefined;
		items.push(stringOf(item[1] as string));
		rest = rest.slice(item[0].length);
		if (rest.startsWith(",")) rest = rest.slice(1);
		else if (rest !== "") return undefined;
	}
	return items;
}

const TABLE = ["mcp_servers", "afora"] as const;
const NAME = `[${TABLE.join(".")}]`;

/** The keys of a server that is not started as a command. */
const REMOTE = new Set([
	"url",
	"bearer_token_env_var",
	"http_headers",
	"env_http_headers",
]);

/** Whether `path` is `mcp_servers.afora`, or under it. */
const isOurs = (path: readonly string[]) =>
	path[0] === TABLE[0] && path[1] === TABLE[1];

const tomlOf = (value: string | readonly string[]) =>
	typeof value === "string"
		? JSON.stringify(value)
		: `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;

/** A `config.toml` with nothing but the server `afora`. */
export const codexConfigOf = ({ command, args }: McpServer): string =>
	`${NAME}\ncommand = ${tomlOf(command)}\nargs = ${tomlOf(args)}\n`;

/**
 * `text` (a `config.toml`, or `undefined` for none) with the MCP server
 * `afora`, or why it is refused. An entry that runs the same command is left
 * as it is, whatever else it sets, as is one that runs a server of
 * `own.keep`. One that runs another is refused without `force`, unless it is
 * of `own.replace`; only its `command` and `args` change.
 */
export function withCodexServer(
	text: string | undefined,
	server: McpServer,
	force = false,
	own: {
		readonly keep?: readonly McpServer[];
		readonly replace?: readonly McpServer[];
	} = {},
): string | { readonly refuse: string } {
	const source = text ?? "";
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = (keys: readonly ("command" | "args")[]) =>
		keys.map((key) => `${key} = ${tomlOf(server[key])}${eol}`).join("");
	const appended = () => {
		const gap =
			source.trim() === "" ? "" : source.endsWith("\n") ? eol : eol + eol;
		return `${source}${gap}${NAME}${eol}${lines(["command", "args"])}`;
	};

	let statements: Statement[];
	try {
		statements = new Scanner(source).statements();
	} catch (error) {
		if (error instanceof Unreadable) return { refuse: UNREADABLE };
		throw error;
	}
	// Only [mcp_servers.<name>] tables can be extended by adding one more.
	const fixed = statements.some(
		(item) =>
			item.path[0] === TABLE[0] &&
			(item.kind === "pair"
				? item.path.length - item.own < (isOurs(item.path) ? 2 : 1)
				: item.kind === "array" &&
					(item.path.length === 1 || isOurs(item.path))),
	);
	if (fixed) {
		return {
			refuse: `sets ${TABLE[0]} in a form init does not edit; write each server as a [${TABLE[0]}.<name>] table, then run init again`,
		};
	}
	const ours = statements.filter((item) => isOurs(item.path));
	if (ours.length === 0) return appended();

	const tables = ours.filter(
		(item) => item.kind === "table" && item.path.length === 2,
	);
	const pairs = ours.filter(
		(item) => item.kind === "pair" && item.path.length === 3 && item.own === 1,
	) as Extract<Statement, { kind: "pair" }>[];
	const keys = pairs.map((item) => item.path[2] as string);
	if (tables.length > 1 || new Set(keys).size !== keys.length) {
		return { refuse: `defines ${NAME} or one of its keys twice; fix it` };
	}
	if (keys.some((key) => REMOTE.has(key))) {
		return {
			refuse: `${NAME} is a server reached by URL; remove it, then run init again`,
		};
	}
	const pairOf = (key: string) => pairs.find((item) => item.path[2] === key);
	const command = pairOf("command");
	const args = pairOf("args");
	const set = (pair: typeof command, value: string | readonly string[]) => {
		if (!pair) return false;
		const given = source.slice(pair.from, pair.to);
		try {
			return (
				JSON.stringify(
					typeof value === "string" ? stringOf(given) : stringsOf(given),
				) === JSON.stringify(value)
			);
		} catch {
			return false;
		}
	};
	const runs = (item: McpServer) =>
		set(command, item.command) && set(args, item.args);
	if (runs(server) || own.keep?.some(runs)) return source;
	if (!force && !own.replace?.some(runs)) {
		return {
			refuse: `${NAME} is already set to something else; pass --force to replace it`,
		};
	}
	const table = tables[0];
	// Only tables under it: the table itself may still be added.
	if (table?.kind !== "table") return appended();
	const edits: { from: number; to: number; value: string }[] = [];
	const missing: ("command" | "args")[] = [];
	for (const key of ["command", "args"] as const) {
		const pair = key === "command" ? command : args;
		if (pair) {
			edits.push({ from: pair.from, to: pair.to, value: tomlOf(server[key]) });
		} else missing.push(key);
	}
	if (missing.length > 0) {
		const broken = source.slice(0, table.next).endsWith("\n") ? "" : eol;
		edits.push({
			from: table.next,
			to: table.next,
			value: `${broken}${lines(missing)}`,
		});
	}
	let result = source;
	for (const edit of edits.sort((a, b) => b.from - a.from)) {
		result = `${result.slice(0, edit.from)}${edit.value}${result.slice(edit.to)}`;
	}
	return result;
}
