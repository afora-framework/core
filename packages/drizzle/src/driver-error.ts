import { Exception, ExceptionLayers } from "@afora/core";

/** The name `@afora/core` gives an error that is not an exception once wrapped. */
const UNEXPECTED_ERROR = "UnexpectedError";

/** What a failed query of a driver keeps: the fields that name the schema, never data. */
interface DriverFailure {
	readonly operation: string;
	readonly code?: string;
	readonly constraint?: string;
	readonly table?: string;
	readonly column?: string;
}

/** The fields of a driver error that name the schema, kept when they are strings. */
const SCHEMA_FIELDS = ["constraint", "table", "column"] as const;

/** Quoted words a database message names the schema with; any other quoted text is data. */
const IDENTIFIER =
	/\b(?:relation|constraint|column|table|type|index|schema|function|sequence|database|role|encoding|operator|extension|enum|view|trigger|domain|collation)\s*$/i;

/** The longest message kept from a driver. */
const MAX_MESSAGE = 300;

/**
 * Whether the message of `error` is the SQL of a query and its bound
 * parameters, as the message of the `DrizzleQueryError` of drizzle-orm is:
 * the driver error it wraps, its cause, is read instead. A driver error can
 * also hold the query and its parameters in fields of its own (PGlite does):
 * only its message and the fields naming the schema are kept.
 */
function wrapsQuery(error: Error): boolean {
	return (
		error.name === "DrizzleQueryError" || /^Failed query:/.test(error.message)
	);
}

/** The message of a driver with every quoted value it echoes replaced. */
function redacted(message: string): string {
	const text = message
		.replace(/"(?:[^"\\]|\\.|"")*"/g, (quoted, offset: number) =>
			IDENTIFIER.test(message.slice(0, offset)) ? quoted : '"…"',
		)
		.replace(/'(?:[^'\\]|\\.|'')*'/g, "'…'")
		.replace(/\b0x[0-9a-f]+(?:\s+0x[0-9a-f]+)*/gi, "0x…");
	const [line = ""] = text.split("\n");
	return line.length > MAX_MESSAGE ? `${line.slice(0, MAX_MESSAGE)}…` : line;
}

/**
 * A driver error as an `UnexpectedError` of the repository layer that keeps
 * only the message of the database (with any value it quotes replaced) and
 * the fields naming the schema: never the SQL, the bound parameters or the
 * `detail` of Postgres, which can hold the values of the row. Its cause is
 * a copy with the same, never the driver error. An exception passes as it is.
 */
export function driverFailure(
	error: unknown,
	source: string,
	operation: string,
): unknown {
	if (error instanceof Exception) return error;
	let driver: Error | undefined;
	for (
		let current: unknown = error, depth = 0;
		current instanceof Error && depth < 6;
		current = current.cause, depth++
	) {
		if (!wrapsQuery(current)) {
			driver = current;
			break;
		}
	}
	const message = driver
		? redacted(driver.message) || "The database refused the query."
		: "The database refused the query.";
	const fields = (driver ?? {}) as Record<string, unknown>;
	const details: Record<string, string> = { operation };
	if (typeof fields.code === "string") details.code = fields.code;
	for (const field of SCHEMA_FIELDS) {
		if (typeof fields[field] === "string") details[field] = fields[field];
	}
	const cause = new Error(message);
	cause.name =
		driver && typeof driver.name === "string" ? driver.name : "Error";
	if (details.code !== undefined)
		Object.defineProperty(cause, "code", {
			value: details.code,
			enumerable: true,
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
