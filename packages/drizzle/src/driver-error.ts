import { Exception, ExceptionLayers, RepositoryDeadlock } from "@afora/core";

/** The name `@afora/core` gives an error that is not an exception once wrapped. */
const UNEXPECTED_ERROR = "UnexpectedError";

/** A call the database ended to break a deadlock: of Postgres, and of MySQL. */
const DEADLOCKS: ReadonlySet<string> = new Set(["40P01", "ER_LOCK_DEADLOCK"]);

/**
 * The errors of MySQL after which its transaction may be gone: a deadlock ends
 * it, and a lock wait timeout does where the server is set to.
 */
const LOSSES: ReadonlySet<string> = new Set([
	"ER_LOCK_DEADLOCK",
	"ER_LOCK_WAIT_TIMEOUT",
]);

/** A number a column does not hold: of Postgres, and of MySQL. */
const OUT_OF_RANGE: ReadonlySet<string> = new Set([
	"22003",
	"ER_WARN_DATA_OUT_OF_RANGE",
	"ER_DATA_OUT_OF_RANGE",
]);

/** Whether the code of `error`, or of one of its causes, is one of `codes`. */
function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
	for (
		let current: unknown = error, depth = 0;
		current instanceof Error && depth < 6;
		current = current.cause, depth++
	) {
		const code = codeOf(current as unknown as Record<string, unknown>);
		if (code !== undefined && codes.has(code)) return true;
	}
	return false;
}

/** Whether the database ended the call of `error` to break a deadlock. */
export const isDeadlock = (error: unknown): boolean =>
	hasCode(error, DEADLOCKS);

/** Whether the transaction `error` failed in can no longer be written in. */
export const losesTransaction = (error: unknown): boolean =>
	hasCode(error, LOSSES);

/** What a failed query of a driver keeps: the fields that name the schema, never data. */
interface DriverFailure {
	readonly operation: string;
	readonly code?: string;
	readonly constraint?: string;
	readonly table?: string;
	readonly column?: string;
	readonly statement?: string;
	/** The statements of DDL that ran before the one that failed, and stay. */
	readonly applied?: readonly string[];
}

/**
 * The fields of a driver error that name the schema, kept when they are
 * strings: `constraint` (pg, PGlite) or `constraint_name` (postgres-js).
 */
const SCHEMA_FIELDS = ["constraint", "table", "column"] as const;

/** Quoted words a database message names the schema with; any other quoted text is data. */
const IDENTIFIER =
	/\b(?:relation|constraint|column|table|type|index|schema|function|sequence|database|role|encoding|operator|extension|enum|view|trigger|domain|collation)\s*$/i;

/** The longest message kept from a driver. */
const MAX_MESSAGE = 300;

/** What stands for the message of a failure whose only message is the query. */
const REFUSED = "The database refused the query.";

/**
 * Whether `error` holds a query with its bound parameters, as the
 * `DrizzleQueryError` of drizzle-orm does (`query`, `params`, and a message
 * made of both): its message is not read, the driver error it wraps, its
 * cause, is. A driver error can also hold the query and its parameters in
 * fields of its own (PGlite does): only its message and the fields naming
 * the schema are kept.
 */
function holdsQuery(error: Error): boolean {
	const fields = error as Error & { query?: unknown; params?: unknown };
	return (
		(typeof fields.query === "string" && Array.isArray(fields.params)) ||
		error.message.includes("Failed query:")
	);
}

/** Whether `error` is an error of a database driver: it names a `code` or an `errno`. */
function isDriverError(error: Error): boolean {
	const fields = error as Error & { code?: unknown; errno?: unknown };
	return (
		typeof fields.code === "string" ||
		typeof fields.errno === "string" ||
		typeof fields.errno === "number"
	);
}

/**
 * The first line of a driver message with every value it quotes replaced: a
 * quote that does not follow a word naming the schema (`relation "t"`,
 * `constraint "c"`) starts a value, and a driver does not escape a quote
 * inside a value, so everything from it to the end of the line goes.
 */
function redacted(message: string): string {
	const [line = ""] = message.split("\n");
	let kept = "";
	for (let index = 0; index < line.length; index++) {
		const char = line[index] as string;
		if (char !== '"' && char !== "'") {
			kept += char;
			continue;
		}
		const end = char === '"' ? line.indexOf('"', index + 1) : -1;
		if (end !== -1 && IDENTIFIER.test(line.slice(0, index))) {
			kept += line.slice(index, end + 1);
			index = end;
			continue;
		}
		kept += `${char}…`;
		break;
	}
	const text = kept.replace(/\b0x[0-9a-f]+(?:\s+0x[0-9a-f]+)*/gi, "0x…");
	return capped(text);
}

/** `text` cut to `MAX_MESSAGE` characters. */
function capped(text: string): string {
	return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

/** The SQLSTATE of a driver error: `errno` where `code` is the driver's own (Bun SQL). */
function codeOf(fields: Record<string, unknown>): string | undefined {
	const { code, errno } = fields;
	if (
		typeof code === "string" &&
		code.startsWith("ERR_") &&
		typeof errno === "string"
	)
		return errno;
	return typeof code === "string" ? code : undefined;
}

/**
 * A driver error as an `UnexpectedError` of the repository layer that keeps
 * only the message of the database (with any value it quotes replaced), its
 * code and the fields naming the schema: never the SQL, the bound
 * parameters or the `detail` of Postgres, which can hold the values of the
 * row. A deadlock is a `RepositoryDeadlock`. Its cause is a copy with the same message and code and the stack
 * frames of the driver error, never the driver error. An exception, and an
 * error that is neither a query nor of a driver (no `code`, no `errno`),
 * pass as they are.
 */
export function driverFailure(
	error: unknown,
	source: string,
	operation: string,
	extra: {
		readonly statement?: string;
		readonly applied?: readonly string[];
	} = {},
): unknown {
	if (error instanceof Exception || !(error instanceof Error)) return error;
	const chain: Error[] = [];
	for (
		let current: unknown = error, depth = 0;
		current instanceof Error && depth < 6;
		current = current.cause, depth++
	) {
		chain.push(current);
	}
	if (!chain.some((link) => holdsQuery(link) || isDriverError(link)))
		return error;
	const driver = chain.find(
		(link) => !link.message.includes("Failed query:") && !isWrapper(link),
	);
	const reason = (driver && redacted(driver.message)) || REFUSED;
	const fields = (driver ?? {}) as Record<string, unknown>;
	const details: Record<string, unknown> = { operation };
	const code = codeOf(fields);
	if (code !== undefined) details.code = code;
	for (const field of SCHEMA_FIELDS) {
		// Bun gives every error a numeric `column`: only a string names the schema.
		const value = [fields[field], fields[`${field}_name`]].find(
			(candidate) => typeof candidate === "string",
		);
		if (typeof value === "string") details[field] = value;
	}
	// DDL binds no parameters: the statement holds no value of a row (a
	// DEFAULT of the schema can appear in it).
	if (extra.statement !== undefined) details.statement = extra.statement;
	if (extra.applied !== undefined) details.applied = extra.applied;
	const message =
		extra.statement === undefined
			? `${reason}${adviceOn(reason, code)}`
			: `${reason} (in: ${capped(extra.statement)})`;
	const cause = new Error(reason);
	cause.name = driver?.name ?? "Error";
	if (code !== undefined)
		Object.defineProperty(cause, "code", { value: code, enumerable: true });
	const frames = (driver?.stack ?? "")
		.split("\n")
		.filter((line) => /^\s+at /.test(line));
	cause.stack = [`${cause.name}: ${reason}`, ...frames].join("\n");
	if (code !== undefined && DEADLOCKS.has(code))
		return new RepositoryDeadlock({
			source,
			details: { operation },
			cause,
		});
	return new Exception<DriverFailure>({
		layer: ExceptionLayers.Repository,
		name: UNEXPECTED_ERROR,
		source,
		message,
		details: details as unknown as DriverFailure,
		cause,
	});
}

/** Whether the database refused a number its column does not hold. */
export const isOutOfRange = (error: unknown): boolean =>
	hasCode(error, OUT_OF_RANGE);

/**
 * Whether `error` only wraps the driver error, as the `DrizzleQueryError`
 * does (the query and its parameters, with the driver error as its cause).
 */
function isWrapper(error: Error): boolean {
	const fields = error as Error & { query?: unknown; params?: unknown };
	return (
		typeof fields.query === "string" &&
		Array.isArray(fields.params) &&
		error.cause instanceof Error &&
		!isDriverError(error)
	);
}

/** What a query of the application says beside the error when a table lacks a column. */
const adviceOn = (reason: string, code: string | undefined): string =>
	// The codes of Postgres and of MySQL for a column that does not exist.
	code === "42703" ||
	code === "ER_BAD_FIELD_ERROR" ||
	/no such column/i.test(reason)
		? '. The table lacks a column that its Drizzle table has: add it first, with app.migrate({ mode: "apply", lock }) or a migration of your own.'
		: "";

/** Runs `work`, giving a driver error that leaves it as `driverFailure`. */
export async function shielded<Result>(
	source: string,
	operation: string,
	work: () => Promise<Result> | Result,
): Promise<Result> {
	try {
		return await work();
	} catch (error) {
		throw driverFailure(error, source, operation);
	}
}
