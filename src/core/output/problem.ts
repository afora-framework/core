import { Exception, errorMessageOf } from "../exception/exception";
import { MAX_ISSUES } from "../parse/parse";
import type { Issue } from "../parse/types/parse.interface";
import { currentOf } from "../repository/current";
import { responseJsonOf } from "../use-case/response";
import { takeStatus } from "../use-case/status";
import { isDeclaredError, isInternalError, raisedOf } from "./status";
import type { Problem, ProblemOptions } from "./types/output.interface";

/** The media type of a problem response. */
export const PROBLEM_MEDIA_TYPE = "application/problem+json";

const INTERNAL = "Internal error.";

/**
 * The operations whose `invoke` a transform replaced: what they give may
 * hide keys of the response, so their problems leave the stored entity out.
 */
export const replacedInvoke = new WeakSet<object>();

/**
 * An RFC 9457 problem for `error`. `issues` (`path`, `code`, `message`; no
 * values or causes; the first `MAX_ISSUES` at most) is present only for a
 * 400, `trace` only with `debug`, and the `detail` of a 5xx is
 * `"Internal error."` unless `debug` is set or
 * the output declares the exception (its name in `statuses`, or a class of
 * `operation.errors`, except afora's internal ones), so internal messages do not leak.
 * An internal exception (`InvalidUseCaseResponse`, `InvalidUseCaseStep`, ...)
 * is masked and has no `issues` at any status, even one `statuses` chose,
 * unless `debug` is set. `current` is the stored entity, masked, when the
 * standard update, delete or restore the operation invokes expected another
 * version of it (not one of its dependencies, nor a repository call written
 * by hand), unless a transform replaced the `invoke` of `operation`. `code`
 * and `retryAfter` are those of a `UseCaseLimitReached`, and `retryAfter`
 * that of the `ModelLimitReached` of `@afora/ai`.
 */
export function problemOf(error: unknown, options: ProblemOptions): Problem {
	const { status, debug = false, statuses, operation } = options;
	const exception = error instanceof Exception ? error : undefined;
	const title = exception?.name ?? "UnexpectedError";
	const message = exception?.message ?? errorMessageOf(error);
	const raised = exception && raisedOf(exception);
	const masked = !debug && isInternalError(error);
	const rawIssues = (raised?.details as { issues?: unknown } | undefined)
		?.issues;
	const issues =
		status === 400 && !masked && Array.isArray(rawIssues)
			? (rawIssues as readonly Issue[]).slice(0, MAX_ISSUES).map((issue) => ({
					path: [...issue.path],
					code: issue.code as string,
					message: issue.message,
				}))
			: undefined;
	const current =
		raised &&
		!masked &&
		status < 500 &&
		options.current !== false &&
		!(operation && replacedInvoke.has(operation))
			? currentOf(exception, raised)
			: undefined;
	const limit =
		raised?.name === "UseCaseLimitReached" ||
		raised?.name === "ModelLimitReached"
			? (raised.details as { code?: string; retryAfter?: number } | undefined)
			: undefined;
	return {
		type: `urn:afora:exception:${title}`,
		title,
		status,
		detail:
			masked ||
			(status >= 500 && !debug && !isDeclaredError(error, operation, statuses))
				? INTERNAL
				: message,
		...(raised ? { layer: raised.layer } : {}),
		...(issues ? { issues } : {}),
		...(current ? { current: outputValueOf(current) } : {}),
		...(limit?.code === undefined ? {} : { code: limit.code }),
		...(limit?.retryAfter === undefined
			? {}
			: { retryAfter: limit.retryAfter }),
		...(debug
			? {
					trace: exception
						? exception.toString()
						: error instanceof Error && errorMessageOf(error) !== error.message
							? `${error.name}: ${errorMessageOf(error)}`
							: String(error),
				}
			: {}),
	};
}

/**
 * The JSON a sink sends: `JSON.parse(JSON.stringify(value))`. Every record
 * goes through its `toJSON`, and a response declared by a blueprint is
 * masked by it, so sensitive values are always masked. A
 * status chosen with `withStatus` is not part of the value: a sink that does
 * not speak HTTP ignores it.
 */
export function outputValueOf(value: unknown): unknown {
	const text = JSON.stringify(responseJsonOf(takeStatus(value).body));
	return text === undefined ? undefined : JSON.parse(text);
}
