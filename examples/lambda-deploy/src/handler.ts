import {
	type LambdaContext,
	type LambdaEvent,
	lambdaHandler,
} from "@afora/lambda";
import { App } from "./app";

// Built once per execution environment; start() runs on the first request.
const handle = lambdaHandler(App.outputs.Http.build(), { start: App });

/** Headers whose values are credentials: written to the logs as "[redacted]". */
const SECRET_HEADERS = new Set([
	"authorization",
	"proxy-authorization",
	"cookie",
	"set-cookie",
	"x-api-key",
	"x-amz-security-token",
]);
const REDACTED = "[redacted]";

/**
 * The event with the values of credential headers and the cookies of payload
 * 2.0 replaced, for the logs: a recorded event is read by whoever reads the
 * log group, and becomes a fixture.
 */
export function redacted(event: LambdaEvent): LambdaEvent {
	const copy = structuredClone(event) as Record<string, unknown>;
	for (const key of ["headers", "multiValueHeaders"]) {
		const headers = copy[key];
		if (typeof headers !== "object" || headers === null) continue;
		for (const [name, value] of Object.entries(headers)) {
			if (!SECRET_HEADERS.has(name.toLowerCase())) continue;
			(headers as Record<string, unknown>)[name] = Array.isArray(value)
				? value.map(() => REDACTED)
				: REDACTED;
		}
	}
	if (Array.isArray(copy.cookies))
		copy.cookies = copy.cookies.map(() => REDACTED);
	return copy as LambdaEvent;
}

export const handler = (event: LambdaEvent, context: LambdaContext) => {
	// RECORD_EVENTS=1 writes each event to CloudWatch, to record real events as
	// fixtures; credentials and cookies are redacted (the body is written as is).
	if (process.env.RECORD_EVENTS === "1")
		console.log(JSON.stringify(redacted(event)));
	return handle(event, context);
};
