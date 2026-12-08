import { describe, expect, it } from "bun:test";
import { Exception, ExceptionLayers, exceptionOf } from "@afora/core";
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

	it("SEC-57: replaces the values a driver message quotes, keeping the names of the schema", () => {
		const message = (text: string) =>
			(driverFailure(wrapped(new Error(text)), "R", "insert") as Exception)
				.message;
		expect(message('invalid input syntax for type integer: "test-value"')).toBe(
			'invalid input syntax for type integer: "…"',
		);
		expect(message('value "test-value" is out of range for type integer')).toBe(
			'value "…" is out of range for type integer',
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
		).toBe("CHECK constraint failed: length(secret) < '…'");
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
		expect(String(driverFailure("test-value", "R", "count"))).not.toContain(
			"test-value",
		);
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
});
