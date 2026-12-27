import { frozenJson, type JsonValue } from "../json";
import { Kind } from "../symbols/kind";
import { InvalidDeliveryRequest } from "./engine-exceptions";
import type {
	QueueBackend,
	QueueBackendSettings,
	QueueCapabilities,
} from "./types/queue.interface";

const METHODS = [
	"send",
	"receive",
	"extend",
	"done",
	"release",
	"reject",
] as const;

const NAME = /^[A-Za-z_$][\w$]*$/;

function capabilitiesProblem(value: unknown): string | undefined {
	const { maxDelay, uniqueKeys, ordering, maxBytes } = (value ??
		{}) as Partial<QueueCapabilities>;
	if (!Number.isSafeInteger(maxDelay) || (maxDelay as number) < 0) {
		return "Expected capabilities.maxDelay to be whole milliseconds, 0 for none.";
	}
	if (!Number.isSafeInteger(maxBytes) || (maxBytes as number) < 1) {
		return "Expected capabilities.maxBytes to be a whole number of at least 1.";
	}
	return typeof uniqueKeys === "boolean" && typeof ordering === "boolean"
		? undefined
		: "Expected capabilities.uniqueKeys and capabilities.ordering to be true or false.";
}

/**
 * A backend for the `queues` of an application, over the functions that send
 * and receive. A package exports a function that calls it, and lists it in the
 * `queues` of its `"afora"` field under the same `name`. `queueContract`
 * checks one.
 */
export function queueBackendOf(settings: QueueBackendSettings): QueueBackend {
	const fail = (reason: string): never => {
		throw new InvalidDeliveryRequest({
			source: "queueBackendOf",
			details: { reason },
		});
	};
	const { name, opaque = false, address, capabilities, messagesOf } = settings;
	if (typeof name !== "string" || !NAME.test(name)) {
		fail("Expected the name of a queue backend to be an identifier.");
	}
	for (const method of METHODS) {
		if (typeof settings[method] !== "function") {
			fail(`Expected ${method} of the queue backend to be a function.`);
		}
	}
	if (messagesOf !== undefined && typeof messagesOf !== "function") {
		fail("Expected messagesOf of the queue backend to be a function.");
	}
	if (address !== undefined && typeof address !== "string") {
		fail("Expected the address of the queue backend to be a text.");
	}
	const problem = capabilitiesProblem(capabilities);
	if (problem !== undefined) fail(problem);
	const given = settings.options ?? {};
	if (typeof given !== "object" || Array.isArray(given)) {
		fail("Expected the options of the queue backend to be an object.");
	}
	const options = frozenJson(
		Object.fromEntries(
			Object.entries(given).filter(([, value]) => value !== undefined),
		),
		"The options of a queue backend",
		fail,
	) as Readonly<Record<string, JsonValue>>;
	const { maxDelay, uniqueKeys, ordering, maxBytes } = capabilities;
	return Object.freeze({
		[Kind]: "queue-backend" as const,
		name,
		options,
		opaque,
		...(address === undefined ? {} : { address }),
		capabilities: Object.freeze({ maxDelay, uniqueKeys, ordering, maxBytes }),
		send: (message) => settings.send(message),
		receive: (wanted) => settings.receive(wanted),
		extend: (message) => settings.extend(message),
		done: (message) => settings.done(message),
		release: (message) => settings.release(message),
		reject: (message) => settings.reject(message),
		...(messagesOf === undefined
			? {}
			: { messagesOf: (event: unknown) => settings.messagesOf?.(event) }),
	} satisfies QueueBackend);
}

/** Whether `value` was made by {@link queueBackendOf}. @internal */
export function isQueueBackend(value: unknown): value is QueueBackend {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { readonly [Kind]?: unknown })[Kind] === "queue-backend"
	);
}

/** A job as a message carries it. */
export interface JobMessage {
	/** The id of the delivery: the same however many times it is sent or received. */
	readonly id: string;
	readonly job: string;
	readonly input: JsonValue;
	/** The span that sent it. */
	readonly trace?: string;
}

const ID = /^[\x21-\x7e]{1,128}$/;
/** The ids of spans, as W3C traceparent and `memoryTracer` write them: no text of a sender gets in a trace. */
const TRACE = /^(?:[0-9a-f-]{1,128}|memory-\d{1,15})$/;
/** An id that can be no text of a sender, so that a log may have it. */
const LOGGED_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Whether the log may have `id`, which whoever wrote the message chose. @internal */
export const isLoggedId = (id: string): boolean => LOGGED_ID.test(id);

/** The body of the message of a job. @internal */
export function jobBodyOf({ id, job, input, trace }: JobMessage): string {
	return JSON.stringify({
		afora: 1,
		id,
		job,
		input,
		...(trace === undefined ? {} : { trace }),
	}).replace(
		// Two characters XML has not, which some queues refuse as they are.
		/[\ufffe\uffff]/g,
		(found) => `\\u${found.charCodeAt(0).toString(16)}`,
	);
}

/** The job `body` carries, or `undefined`: anyone who may write to the queue wrote it. @internal */
export function jobMessageOf(body: string): JobMessage | undefined {
	let value: unknown;
	try {
		value = JSON.parse(body);
	} catch {
		return undefined;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	const { afora, id, job, input, trace } = value as Record<string, unknown>;
	if (
		afora !== 1 ||
		typeof id !== "string" ||
		!ID.test(id) ||
		typeof job !== "string" ||
		input === undefined
	) {
		return undefined;
	}
	return {
		id,
		job,
		input: input as JsonValue,
		...(typeof trace === "string" && TRACE.test(trace) ? { trace } : {}),
	};
}

/** The bytes of `text` in UTF-8. @internal */
export const bytesOf = (text: string): number =>
	new TextEncoder().encode(text).length;
