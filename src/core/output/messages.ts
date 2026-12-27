import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { DeliveryRejected } from "../delivery/exceptions";
import type { JsonValue } from "../json";
import type { Issue } from "../parse/types/parse.interface";
import { sensitivePathOf } from "../record/sensitive";
import type { ITraceSpan } from "../tracing/tracing";
import { holdsScope, isPublicAccess } from "../use-case/access";
import { CallerSpanKey, CurrentDeliveryKey } from "../use-case/scope";
import {
	isLiteralEscape,
	isPlain,
	type ParsedReference,
	parseReference,
	walkValue,
} from "../use-case/steps/references";
import type { Principal } from "../use-case/types/access.interface";
import { InvalidOutputStage } from "./exceptions";
import { safeIssuesOf } from "./safe-issues";
import { sinkOf } from "./stage";
import type {
	OperationCallOptions,
	OperationDescriptor,
} from "./types/output.interface";

/** Values by key: constants, and `"$message.<path>"` for what the message has there. */
export type MessageMapping = { readonly [key: string]: JsonValue };

/** The options of the `messages` sink. JSON, so the stage can live in an `afora.json`. */
export interface MessagesOptions {
	/** The queue of the application another system writes to. It has a `backend`, and no jobs. */
	readonly queue: string;
	/** The id of the operation each message runs, `"Orders.receive"`. */
	readonly operation: string;
	/**
	 * The input of the operation, by key: `"$message.order.id"` is what the
	 * message has there, and is left out when it has nothing; anything else is
	 * a constant (`{ literal: "$5" }` for a text that starts with `$`). Without
	 * it, the message is the input.
	 */
	readonly input?: MessageMapping;
	/**
	 * The context of the operation, by key, in the same way. Whoever may write
	 * to the queue chooses what comes from the message.
	 */
	readonly context?: MessageMapping;
	/**
	 * Who the messages run as, always the same: required when the operation
	 * has an `access`. It is never taken from the message.
	 */
	readonly principal?: {
		readonly subject: string;
		readonly scopes?: readonly string[];
		readonly tenants?: { readonly [tenant: string]: readonly string[] };
		readonly emailVerified?: boolean;
		readonly claims?: { readonly [claim: string]: JsonValue };
	};
}

/** What the `messages` sink takes that JSON cannot hold: `messages(options, hooks)`. */
export interface MessagesHooks {
	/**
	 * Makes the input of the operation out of the message, parsed from JSON,
	 * when it takes more than copying fields. The operation checks what it
	 * gives. What it throws makes the message invalid, so it only converts.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: whatever the other system sends
	readonly input?: (message: any) => unknown;
}

/** A message to handle: what the queue calls it, and its text. */
export interface MessageToHandle {
	/** The same however many times the message is delivered. */
	readonly id: string;
	/** JSON text. */
	readonly body: string;
	/** @default 1 */
	readonly attempt?: number;
}

/** What the `messages` sink builds. The application runs it over its queue, with `app.queues`. */
export interface MessageEndpoint {
	readonly queue: string;
	readonly operation: string;
	/**
	 * Runs one message that did not come from the queue: for a test, or a
	 * broker of your own. Rejects with `DeliveryRejected` when no attempt can
	 * run it, and with what the operation throws otherwise.
	 */
	handle(message: MessageToHandle): Promise<void>;
}

type Handler = (
	message: Required<MessageToHandle>,
	span: ITraceSpan | undefined,
) => Promise<void>;

const handlers = new WeakMap<object, Handler>();

/** How the application runs a message of `endpoint`; `undefined` for what another sink built. @internal */
export function messageHandlerOf(endpoint: unknown): Handler | undefined {
	return typeof endpoint === "object" && endpoint !== null
		? handlers.get(endpoint)
		: undefined;
}

const KEYS = ["queue", "operation", "input", "context", "principal"];
const PRINCIPAL_KEYS = [
	"subject",
	"scopes",
	"tenants",
	"emailVerified",
	"claims",
];
const areTexts = (value: unknown): boolean =>
	Array.isArray(value) && value.every((one) => typeof one === "string");

function mappingProblem(name: string, mapping: unknown): string | undefined {
	if (!isPlain(mapping) || Array.isArray(mapping)) {
		return `Expected messages.${name} to be values by key, e.g. { "orderId": "$message.order.id" }.`;
	}
	let problem: string | undefined;
	const refuse = (text: string) => {
		problem ??= `messages.${name} has "${text}": take a value of the message with "$message.<path>", or write { "literal": "${text}" } for the text.`;
	};
	walkValue(
		mapping,
		({ root }, text) => {
			if (root !== "message") refuse(text);
		},
		// Options are JSON already: only a malformed reference gets here.
		((_, text) => refuse(text)) as (issue: unknown, text: string) => never,
	);
	return problem;
}

function principalProblem(principal: unknown): string | undefined {
	if (!isPlain(principal)) {
		return "Expected messages.principal to be { subject, scopes?, tenants?, emailVerified?, claims? }.";
	}
	const { subject, scopes, tenants, emailVerified, claims } = principal;
	if (
		typeof subject !== "string" ||
		subject === "" ||
		Object.keys(principal).some((key) => !PRINCIPAL_KEYS.includes(key)) ||
		(scopes !== undefined && !areTexts(scopes)) ||
		(tenants !== undefined &&
			!(isPlain(tenants) && Object.values(tenants).every(areTexts))) ||
		(emailVerified !== undefined && typeof emailVerified !== "boolean") ||
		(claims !== undefined && (!isPlain(claims) || Array.isArray(claims)))
	) {
		return "Expected messages.principal to be { subject, scopes?, tenants?, emailVerified?, claims? }, with a subject that is not empty.";
	}
	return JSON.stringify(principal).includes('"$message')
		? "messages.principal says who the messages run as, never from the message: anyone who may write to the queue would choose it."
		: undefined;
}

function validate(options: MessagesOptions): string | undefined {
	const given = options as unknown as Readonly<Record<string, unknown>>;
	const unknown = Object.keys(given).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) return `messages has no option "${unknown}".`;
	for (const key of ["queue", "operation"] as const) {
		if (typeof given[key] !== "string" || given[key] === "") {
			return `Expected messages.${key} to be a name.`;
		}
	}
	for (const key of ["input", "context"] as const) {
		const problem =
			given[key] === undefined ? undefined : mappingProblem(key, given[key]);
		if (problem !== undefined) return problem;
	}
	return given.principal === undefined
		? undefined
		: principalProblem(given.principal);
}

/** What `message` has at `path`, among its own keys. */
function valueAt(message: unknown, path: readonly string[]): unknown {
	let value = message;
	for (const key of path) {
		if (typeof value !== "object" || value === null) return undefined;
		if (!Object.hasOwn(value, key)) return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

/** `mapping` with its references looked up; a key whose value is not there is left out. */
function mappedOf(
	mapping: unknown,
	lookup: (reference: ParsedReference) => unknown,
): unknown {
	if (typeof mapping === "string") {
		const reference = parseReference(mapping);
		return reference === undefined ? mapping : lookup(reference);
	}
	if (isLiteralEscape(mapping)) return mapping.literal;
	if (Array.isArray(mapping)) {
		return mapping.map((item) => mappedOf(item, lookup));
	}
	if (!isPlain(mapping)) return mapping;
	return Object.fromEntries(
		Object.entries(mapping).flatMap(([key, item]) => {
			const value = mappedOf(item, lookup);
			return value === undefined ? [] : [[key, value] as const];
		}),
	);
}

/** Whether `value` takes something of the message. */
function isTaken(value: unknown): boolean {
	let taken = false;
	const see = () => {
		taken = true;
	};
	walkValue(value, see, see as never);
	return taken;
}

const issuesOf = (
	blueprint: AnyBlueprint,
	value: unknown,
): readonly Issue[] | undefined =>
	(
		blueprint as unknown as {
			safeParse(value: unknown): { readonly issues?: readonly Issue[] };
		}
	).safeParse(value).issues;

/** The body as JSON: one with a key that would set a prototype is refused, however it is written. */
function parsedOf(body: string, reject: (reason: string) => never): unknown {
	let hostile = false;
	try {
		const value: unknown = /__proto__|\\u/i.test(body)
			? JSON.parse(body, (key, item) => {
					if (key === "__proto__") hostile = true;
					return item;
				})
			: JSON.parse(body);
		if (!hostile) return value;
	} catch {
		// The error quotes the text.
		return reject("The message is not JSON.");
	}
	return reject('The message has a key named "__proto__".');
}

/**
 * Runs an operation for each message another system puts in a queue of the
 * application: `app.queues` receives them, and gives them to it.
 *
 * - The body is JSON. `input` maps its fields to the input of the operation,
 *   whose blueprint checks it; a hook converts what a mapping cannot.
 * - A message that is not valid goes to the dead messages of the queue at
 *   once, and the log says what is wrong without its values. Any other
 *   failure leaves it in the queue, which gives it again.
 * - `CurrentDelivery` is the id of the message, the same each time it is
 *   delivered, and the key of the call to an `idempotent` operation.
 * - An operation with an `access` needs a `principal`, who every message runs
 *   as: `applicationOf` refuses one without it.
 */
export const messages = sinkOf<MessageEndpoint, MessagesOptions, MessagesHooks>(
	{
		name: "messages",
		validate,
		build: (operations, options, _context, hooks) => {
			const { queue, operation: id, input, context = {} } = options;
			const invalid = (reason: string): never => {
				throw new InvalidOutputStage({
					source: "messages",
					details: { reason },
				});
			};
			const operation: OperationDescriptor =
				operations.find((one) => one.id === id) ??
				invalid(
					`messages.operation names "${id}", which is not an operation of the output.`,
				);
			const convert = hooks?.input;
			if (convert !== undefined) {
				if (typeof convert !== "function") {
					invalid("Expected the input hook of messages to be a function.");
				}
				if (input !== undefined) {
					invalid(
						"messages takes its input from a mapping or from a function, not from both.",
					);
				}
			}
			checkConstants("input", input ?? {}, operation.input, invalid);

			const access =
				operation.access === undefined || isPublicAccess(operation.access)
					? undefined
					: operation.access;
			const principal: Principal | undefined =
				options.principal === undefined
					? undefined
					: Object.freeze({
							...options.principal,
							scopes: options.principal.scopes ?? [],
						});
			if (access !== undefined && principal === undefined) {
				invalid(
					`"${id}" has an access, and a message has no user: say who its messages run as in messages.principal, e.g. { "subject": "orders-queue", "scopes": [] }.`,
				);
			}
			if (principal !== undefined && access?.tenant === undefined) {
				const missing = (access?.scopes ?? []).filter(
					(scope) => !holdsScope(principal, scope),
				);
				if (missing.length > 0) {
					invalid(
						`"${id}" asks for ${missing.map((scope) => `"${scope}"`).join(", ")}, which messages.principal does not have.`,
					);
				}
			}

			/** The keys of the context the access fills from the principal, whatever is given. */
			const filled = Object.keys(access?.context ?? {});
			const ofContext = operation.context;
			if (ofContext === undefined) {
				if (options.context !== undefined) {
					invalid(`messages.context is not used: "${id}" declares no context.`);
				}
			} else {
				checkConstants("context", context, ofContext, invalid);
			}
			const contextIssues = (value: unknown, but: readonly string[] = []) =>
				ofContext === undefined
					? []
					: (issuesOf(ofContext, value) ?? []).filter(
							({ path: [top] }) =>
								!filled.includes(String(top)) && !but.includes(String(top)),
						);
			const constants = contextIssues(
				mappedOf(context, () => undefined),
				// Known only with the message, and checked then.
				Object.keys(context).filter((key) => isTaken(context[key])),
			);
			if (ofContext !== undefined && constants.length > 0) {
				invalid(
					`"${id}" runs with a context a message has no user to give: say it in messages.context. Not valid: ${safeIssuesOf(ofContext, constants)}.`,
				);
			}

			const handler: Handler = async ({ id: message, body, attempt }, span) => {
				const reject = (reason: string): never => {
					throw new DeliveryRejected({ source: id, details: { reason } });
				};
				const value = parsedOf(body, reject);
				const lookup = ({ path }: ParsedReference) => valueAt(value, path);
				let given: unknown = value;
				if (input !== undefined) given = mappedOf(input, lookup);
				else if (convert !== undefined) {
					try {
						given = await convert(value);
					} catch {
						// What it throws may quote the message.
						reject(
							`The function that makes the input of "${id}" threw on the message.`,
						);
					}
				}
				const checked = (
					what: string,
					blueprint: AnyBlueprint,
					find: () => readonly Issue[] | undefined,
				) => {
					let issues: readonly Issue[] | undefined;
					try {
						issues = find();
					} catch {
						reject(`The message cannot be read as the ${what} of "${id}".`);
					}
					if (issues !== undefined && issues.length > 0) {
						reject(
							`The message does not fit the ${what} of "${id}": ${safeIssuesOf(blueprint, issues)}.`,
						);
					}
				};
				checked("input", operation.input, () =>
					issuesOf(operation.input, given),
				);
				const contextValue = mappedOf(context, lookup);
				if (ofContext !== undefined) {
					checked("context", ofContext, () => contextIssues(contextValue));
				}
				await operation.invoke(given, {
					...(ofContext === undefined ? {} : { context: contextValue }),
					...(principal === undefined ? {} : { principal }),
					...(operation.idempotent
						? {
								idempotencyKey: `message:${encodeURIComponent(queue)}:${message}`,
							}
						: {}),
					[CurrentDeliveryKey]: Object.freeze({ id: message, attempt }),
					...(span === undefined ? {} : { [CallerSpanKey]: span }),
				} as OperationCallOptions);
			};
			const endpoint: MessageEndpoint = Object.freeze({
				queue,
				operation: id,
				handle: async ({ id: message, body, attempt = 1 }: MessageToHandle) =>
					handler({ id: message, body, attempt }, undefined),
			});
			handlers.set(endpoint, handler);
			return endpoint;
		},
	},
);

/** Refuses a key `blueprint` does not have, and a constant `describe()` would show of a sensitive one. */
function checkConstants(
	name: "input" | "context",
	mapping: MessageMapping,
	blueprint: AnyBlueprint,
	invalid: (reason: string) => never,
): void {
	const keys = Object.keys(mapping);
	const unknown = keys.find((key) => !Object.hasOwn(blueprint.properties, key));
	if (unknown !== undefined) {
		invalid(
			`messages.${name} gives "${unknown}", which is not a key of the ${name} of the operation.`,
		);
	}
	const constants = keys.filter((key) => !isTaken(mapping[key]));
	const secret =
		constants.length === 0 ? undefined : sensitivePathOf(blueprint, constants);
	if (secret !== undefined) {
		invalid(
			`messages.${name} gives the sensitive key "${secret}", which app.describe() would show.`,
		);
	}
}
