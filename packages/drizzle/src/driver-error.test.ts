import { describe, expect, it } from "bun:test";
import {
	Exception,
	ExceptionLayers,
	exceptionOf,
	RepositoryDeadlock,
} from "@afora/core";
import { driverFailure } from "./driver-error";

/** A driver error as drizzle-orm wraps it: the SQL and the parameters in the message. */
function wrapped(cause: Error) {
	return Object.assign(
		new Error("Failed query: insert into t values ($1)\nparams: test-value"),
		{ query: "insert into t values ($1)", params: ["test-value"], cause },
	);
}

describe("SEC-57: driverFailure", () => {
	it("SEC-57: keeps the message and schema fields of the driver, never the query, parameters or detail", () => {
		const driver = Object.assign(
			new Error('new row for relation "t" violates check constraint "t_c"'),
			{
				code: "23514",
				constraint: "t_c",
				table: "t",
				detail: "Failing row contains (test-value).",
				query: "insert into t values ($1)",
				params: ["test-value"],
			},
		);
		const failure = driverFailure(wrapped(driver), "TRepository", "insert");
		expect(failure).toBeInstanceOf(Exception);
		const exception = failure as Exception;
		expect(exception.name).toBe("UnexpectedError");
		expect(exception.layer).toBe(ExceptionLayers.Repository);
		expect(exception.source).toBe("TRepository");
		expect(exception.message).toBe(
			'new row for relation "t" violates check constraint "t_c"',
		);
		expect(exception.details).toEqual({
			operation: "insert",
			code: "23514",
			constraint: "t_c",
			table: "t",
		});
		const cause = exception.cause as Error & Record<string, unknown>;
		expect(cause).not.toBe(driver);
		expect(cause.message).toBe(exception.message);
		expect(cause.code).toBe("23514");
		expect(cause.params).toBeUndefined();
		expect(cause.cause).toBeUndefined();
		const texts = [
			String(exception),
			JSON.stringify(exception),
			String(cause),
			JSON.stringify(cause),
			cause.stack ?? "",
		].join("\n");
		expect(texts).not.toContain("test-value");
		expect(texts).not.toContain("Failed query");
	});

	it("SEC-57: replaces the values a driver message quotes, to the end of the line, keeping the names of the schema", () => {
		const message = (text: string) =>
			(driverFailure(wrapped(new Error(text)), "R", "insert") as Exception)
				.message;
		expect(message('invalid input syntax for type integer: "test-value"')).toBe(
			'invalid input syntax for type integer: "…',
		);
		// A driver does not escape a quote inside a value.
		expect(
			message('invalid input syntax for type integer: "test" value" tail'),
		).toBe('invalid input syntax for type integer: "…');
		expect(message('value "test-value" is out of range for type integer')).toBe(
			'value "…',
		);
		expect(
			message(
				'null value in column "secret" of relation "t" violates not-null constraint',
			),
		).toBe(
			'null value in column "secret" of relation "t" violates not-null constraint',
		);
		expect(
			message("CHECK constraint failed: length(secret) < 'test-value'"),
		).toBe("CHECK constraint failed: length(secret) < '…");
		expect(message("first line\ntest-value")).toBe("first line");
	});

	it("SEC-57: reads the fields of postgres-js and the SQLSTATE of Bun SQL", () => {
		const postgresJs = driverFailure(
			Object.assign(new Error('violates check constraint "t_c"'), {
				code: "23514",
				constraint_name: "t_c",
				table_name: "t",
				column_name: "secret",
				detail: "Failing row contains (test-value).",
			}),
			"R",
			"insert",
		) as Exception;
		expect(postgresJs.details).toEqual({
			operation: "insert",
			code: "23514",
			constraint: "t_c",
			table: "t",
			column: "secret",
		});
		const bunSql = driverFailure(
			Object.assign(new Error('violates check constraint "t_c"'), {
				code: "ERR_POSTGRES_SERVER_ERROR",
				errno: "23514",
				detail: "Failing row contains (test-value).",
			}),
			"R",
			"insert",
		) as Exception;
		expect((bunSql.details as { code?: string }).code).toBe("23514");
		expect(JSON.stringify(bunSql)).not.toContain("test-value");
	});

	it("SEC-57: keeps the stack frames of the driver error in the copy, never its message", () => {
		const driver = Object.assign(new Error('value "test-value" refused'), {
			code: "XX000",
		});
		const cause = (driverFailure(wrapped(driver), "R", "insert") as Exception)
			.cause as Error;
		const frames = (driver.stack ?? "")
			.split("\n")
			.filter((line) => /^\s+at /.test(line));
		expect(frames.length).toBeGreaterThan(0);
		expect(cause.stack).toBe([`Error: value "…`, ...frames].join("\n"));
		expect(cause.stack).not.toContain("test-value");
	});

	it("SEC-57: names the DDL statement of a failed migration", () => {
		const failure = driverFailure(
			Object.assign(new Error("duplicate column name: tags"), {
				code: "SQLITE_ERROR",
			}),
			"R",
			"migrate",
			{ statement: 'ALTER TABLE "t" ADD COLUMN "tags" text' },
		) as Exception;
		expect(failure.message).toBe(
			'duplicate column name: tags (in: ALTER TABLE "t" ADD COLUMN "tags" text)',
		);
		expect((failure.details as { statement?: string }).statement).toBe(
			'ALTER TABLE "t" ADD COLUMN "tags" text',
		);
	});

	it("SEC-57: gives a message of its own when the only message is the query", () => {
		const failure = driverFailure(
			Object.assign(new Error("Failed query: select 1\nparams: test-value"), {
				query: "select 1",
				params: ["test-value"],
			}),
			"R",
			"findMany",
		) as Exception;
		expect(failure.message).toBe("The database refused the query.");
		expect(JSON.stringify(failure)).not.toContain("test-value");
	});

	it("SEC-57: never reads a wrapper whose message holds the query further in", () => {
		const outer = Object.assign(
			new Error(
				"save failed: Failed query: insert into t values ($1)\nparams: test-value",
			),
			{ code: "E_SAVE" },
		);
		const failure = driverFailure(outer, "R", "insert") as Exception;
		expect(failure.message).toBe("The database refused the query.");
		expect(JSON.stringify(failure)).not.toContain("test-value");
		expect(String(failure.cause)).not.toContain("test-value");
		const withCause = driverFailure(
			Object.assign(
				new Error("save failed: Failed query: x\nparams: test-value"),
				{
					cause: Object.assign(new Error('violates check constraint "t_c"'), {
						code: "23514",
					}),
				},
			),
			"R",
			"insert",
		) as Exception;
		expect(withCause.message).toBe('violates check constraint "t_c"');
	});

	it("SEC-57: caps the statement a migration error names", () => {
		const failure = driverFailure(
			Object.assign(new Error("syntax error"), { code: "SQLITE_ERROR" }),
			"R",
			"migrate",
			{ statement: `ALTER TABLE "t" ${"x".repeat(1000)}` },
		) as Exception;
		expect(failure.message.length).toBeLessThan(330);
		expect(failure.message.endsWith("…)")).toBe(true);
	});

	it("passes an error that is neither a query nor of a driver as it is", () => {
		const bug = new TypeError("not a function");
		expect(driverFailure(bug, "R", "insert")).toBe(bug);
		expect(driverFailure("thrown", "R", "insert")).toBe("thrown");
	});

	it("passes an exception as it is", () => {
		const Declared = exceptionOf({
			layer: ExceptionLayers.Repository,
			name: "Declared",
			message: "declared",
		});
		const exception = new Declared({ source: "R" });
		expect(driverFailure(exception, "R", "insert")).toBe(exception);
	});

	it("a deadlock is an exception with a name, on each driver (#606)", () => {
		for (const fields of [
			{ code: "40P01" },
			{ code: "ERR_POSTGRES_SERVER_ERROR", errno: "40P01" },
		]) {
			const failure = driverFailure(
				wrapped(Object.assign(new Error("deadlock detected"), fields)),
				"R",
				"findOne",
			);
			expect(failure).toBeInstanceOf(RepositoryDeadlock);
			expect((failure as Exception).details).toEqual({ operation: "findOne" });
			expect(((failure as Exception).cause as Error).message).toBe(
				"deadlock detected",
			);
		}
	});
});
