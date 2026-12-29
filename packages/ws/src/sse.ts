import {
	blueprintOf,
	InvalidOutputStage,
	type OutputStatuses,
	type Principal,
	transformOf,
} from "@afora/core";
import {
	eventStreamComment,
	eventStreamFrame,
	type StageStream,
	type StoredEvents,
	type StreamCaller,
	type StreamRequest,
} from "@afora/core/experimental";
import {
	InvalidSseRequest,
	SseStreamLimit,
	SseStreamsFull,
	WsTopicForbidden,
} from "./exceptions";
import { hears, type WsHub, type WsSocket } from "./hub";
import {
	checkLiveInputs,
	isTold,
	type LiveOptions,
	liveProblem,
	liveQueriesOf,
	topicsFor,
	within,
} from "./live";
import type { WsValues } from "./sink";
import { after, MAX_TIMER_MS } from "./timer";
import {
	areTopicPatterns,
	isLongTopic,
	MAX_TOPIC_BYTES,
	type TopicAuthorizer,
	topicGateOf,
} from "./topics";

/** The options of the `sse` stage. JSON, so the stage can live in an `afora.json`. Experimental. */
export interface SseOptions {
	/** The path of the route, `GET {path}?topic=…`; `basePath` is not added. */
	readonly path: string;
	/** The topics a stream may follow: names or patterns where `*` is one segment between `/` (`"posts/*"`). */
	readonly topics: readonly string[];
	/** The key, in the `publishers` of the application, of the hub the events come from. */
	readonly publisher: string;
	/**
	 * Who may open a stream, before its topics are looked at: anyone the sink
	 * authenticated by default, with `scopes`, a `verified` email or a
	 * sign-in with a `secondFactor` when given, or `{ "public": true }`.
	 */
	readonly access?:
		| { readonly public: true }
		| {
				readonly scopes?: readonly string[];
				readonly verified?: true;
				readonly secondFactor?: true;
		  };
	/** The request headers `authorize` reads in its `values`, in lower case. */
	readonly headers?: readonly string[];
	/**
	 * After a reconnection (`Last-Event-ID`), sends first what the stream
	 * missed, from the outbox of the application: it needs `outboxEvents` with
	 * this `publisher`, and `queue` when that has one. Without it, or when what
	 * was missed is not known, the stream starts with an event `reset`.
	 */
	readonly resume?: boolean | { readonly queue: string };
	/**
	 * Also follows live queries, `GET {path}?live=ListOrders:{"status":"open"}`:
	 * an event `live` says that the answer of the caller changed. `topics` may
	 * then be empty.
	 *
	 * @default false
	 */
	readonly live?: boolean | LiveOptions;
	/** @default 15 */
	readonly keepAliveSeconds?: number;
	/**
	 * How often an open stream asks again who calls (`auth.check`, a revoked
	 * key…) and whether they may follow its topics.
	 *
	 * @default 60
	 */
	readonly checkSeconds?: number;
	/** The most topics and live queries of one stream. @default 50 */
	readonly maxTopics?: number;
	/** The most streams one caller has open, in each process. @default 10 */
	readonly maxStreamsPerCaller?: number;
	/** The most streams open in each process, those of nobody known included. @default 10000 */
	readonly maxStreams?: number;
	/** The most bytes that wait for a slow reader; past it, the stream ends. @default 1048576 */
	readonly maxQueueBytes?: number;
}

/** What the `sse` stage takes that JSON cannot hold: `sse(options, hooks)`. Experimental. */
export interface SseHooks {
	/** A check after `topics`, such as ownership: the same function a WebSocket session takes. */
	readonly authorize?: TopicAuthorizer;
}

/** Why a stream ended, in the `data` of its last event, `end`. */
export type SseEndReason =
	/** The credentials reached their date. */
	| "expired"
	/** They no longer hold, or the caller may no longer follow one of the topics. */
	| "forbidden"
	/** A live query could not be read, several times in a row. */
	| "failed"
	/** The reader takes the events slower than they come. */
	| "slow";

/** The default of each option that is a whole number, 1 or more. */
const LIMITS = {
	keepAliveSeconds: 15,
	checkSeconds: 60,
	maxTopics: 50,
	maxStreamsPerCaller: 10,
	maxStreams: 10_000,
	maxQueueBytes: 1_048_576,
} as const;
const KEYS = [
	"path",
	"topics",
	"publisher",
	"access",
	"headers",
	"resume",
	"live",
	...Object.keys(LIMITS),
];
/** An id a client is given and sends back: visible ASCII. */
const EVENT_ID = /^[\x21-\x7e]{1,200}$/;
const PATH = /^(?:\/[A-Za-z0-9._~-]+)+$/;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const areTexts = (value: unknown): boolean =>
	Array.isArray(value) &&
	value.every((item) => typeof item === "string" && item !== "");
const hasOnly = (value: Obj, keys: readonly string[]): boolean =>
	Object.keys(value).every((key) => keys.includes(key));

function isAccess(access: unknown): boolean {
	if (!isObject(access)) return false;
	if ("public" in access) {
		return access.public === true && hasOnly(access, ["public"]);
	}
	return (
		hasOnly(access, ["scopes", "verified", "secondFactor"]) &&
		(access.scopes === undefined || areTexts(access.scopes)) &&
		(access.verified === undefined || access.verified === true) &&
		(access.secondFactor === undefined || access.secondFactor === true)
	);
}

function validate(options: SseOptions): string | undefined {
	const given = options as unknown as Obj;
	const unknown = Object.keys(given).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) return `sse has no option "${unknown}".`;
	const { path, topics, publisher, access, headers, resume, live } = given;
	if (typeof path !== "string" || !PATH.test(path)) {
		return 'Expected sse.path to be a path with no parameters, such as "/events".';
	}
	const liveIssue = liveProblem(live, "sse");
	if (liveIssue !== undefined) return liveIssue;
	if (!areTopicPatterns(topics) || (topics.length === 0 && !live)) {
		return 'Expected sse.topics to be a list such as ["posts/*"], with no empty segment.';
	}
	if (typeof publisher !== "string" || publisher === "") {
		return "Expected sse.publisher to be the key of a publisher of the application.";
	}
	if (access !== undefined && !isAccess(access)) {
		return "Expected sse.access to be { public: true } or { scopes?, verified?, secondFactor? }: a stream has no input or context for the others.";
	}
	if (headers !== undefined && !areTexts(headers)) {
		return "Expected sse.headers to be a list of header names.";
	}
	if (
		resume !== undefined &&
		typeof resume !== "boolean" &&
		!(
			isObject(resume) &&
			hasOnly(resume, ["queue"]) &&
			typeof resume.queue === "string" &&
			resume.queue !== ""
		)
	) {
		return "Expected sse.resume to be true, false or { queue }.";
	}
	for (const key of Object.keys(LIMITS)) {
		const value = given[key];
		if (
			value !== undefined &&
			(!Number.isSafeInteger(value) || (value as number) < 1)
		) {
			return `Expected sse.${key} to be a whole number, 1 or more.`;
		}
	}
	for (const key of ["keepAliveSeconds", "checkSeconds"] as const) {
		if (((given[key] as number) ?? 1) * 1000 > MAX_TIMER_MS) {
			return `Expected sse.${key} to be under 24 days.`;
		}
	}
	return undefined;
}

/** An `authorize` that takes longer has failed. */
const ANSWER_MS = 30_000;

const encoder = new TextEncoder();

/** An event, written once for every stream that is sent it. */
interface Written {
	readonly text: string;
	readonly id: string;
	readonly frame: Uint8Array;
}

function written(id: string | undefined, text: string, data: string): Written {
	const own = id !== undefined && EVENT_ID.test(id) ? id : crypto.randomUUID();
	return {
		text,
		id: own,
		frame: encoder.encode(eventStreamFrame({ id: own, data })),
	};
}

/** What a hub sends a socket, `{ topic, event, eventId? }`, as an event of a stream. */
function writtenPush(text: string): Written {
	let push: unknown;
	try {
		push = JSON.parse(text);
	} catch {
		// A hub that sends text of its own: passed as it is.
	}
	if (!isObject(push)) return written(undefined, text, text);
	const { eventId, ...data } = push;
	return written(
		typeof eventId === "string" ? eventId : undefined,
		text,
		eventId === undefined ? text : JSON.stringify(data),
	);
}

const isHub = (publisher: unknown): publisher is WsHub =>
	typeof publisher === "object" &&
	publisher !== null &&
	["subscribe", "unsubscribe", "publish"].every(
		(name) => typeof (publisher as Obj)[name] === "function",
	);

interface QueueSettings {
	readonly maxBytes: number;
	readonly keepAliveMs: number;
	/** Once, when the stream ends for any reason. */
	readonly released: () => void;
}

/** The body of one stream: what waits to be read, up to `maxBytes`. */
function queueOf({ maxBytes, keepAliveMs, released }: QueueSettings) {
	let waiting: Uint8Array[] = [];
	let bytes = 0;
	let over = false;
	let cancelled = false;
	/** Whether the reader took something, or was waiting, since the last tick. */
	let moved = true;
	let wake: (() => void) | undefined;
	let stopTicking = () => {};

	const release = () => {
		if (over) return;
		over = true;
		stopTicking();
		released();
	};
	const put = (frame: Uint8Array) => {
		waiting.push(frame);
		bytes += frame.byteLength;
		wake?.();
	};
	/** Ends the stream: what waited is dropped, and the last event says why. */
	const end = (reason: SseEndReason) => {
		if (over) return;
		release();
		waiting = [];
		bytes = 0;
		put(
			encoder.encode(
				eventStreamFrame({ event: "end", data: JSON.stringify({ reason }) }),
			),
		);
	};
	const push = (frame: Uint8Array) => {
		if (over) return;
		if (bytes + frame.byteLength > maxBytes) return end("slow");
		put(frame);
	};
	const tick = () => {
		if (over) return;
		if (waiting.length > 0 && !moved) return end("slow");
		moved = false;
		if (waiting.length === 0) push(encoder.encode(eventStreamComment()));
		stopTicking = after(keepAliveMs, tick);
	};

	const stream = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				if (waiting.length === 0 && !over) {
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
					wake = undefined;
				}
				if (cancelled) return;
				moved = true;
				const frame = waiting.shift();
				if (frame !== undefined) {
					bytes -= frame.byteLength;
					controller.enqueue(frame);
				}
				if (over && waiting.length === 0) controller.close();
			},
			cancel() {
				cancelled = true;
				release();
				waiting = [];
				wake?.();
			},
		},
		// Nothing is taken from the queue before the reader asks for it.
		{ highWaterMark: 0 },
	);
	return {
		stream,
		push,
		end,
		release,
		/** The stream is given to its reader, who is kept awake and must keep up. */
		start() {
			if (!over) stopTicking = after(keepAliveMs, tick);
		},
		get over() {
			return over;
		},
	};
}

/** `/live/events` -> `streamLiveEvents`. */
const operationNameOf = (path: string): string =>
	`stream${path
		.split(/[^A-Za-z0-9]+/)
		.filter((word) => word !== "")
		.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
		.join("")}`;

const invalidRequest = (reason: string) =>
	new InvalidSseRequest({ source: "sse", details: { reason } });

const clientGone = () => invalidRequest("The client went away.");

/** A live query as a stream is asked for it: `ListOrders`, or `ListOrders:{"status":"open"}`. */
interface AskedQuery {
	readonly text: string;
	readonly name: string;
	readonly input: Obj;
}

/** The live queries `request` asks for, each once. */
function queriesOf(request: StreamRequest, served: boolean): AskedQuery[] {
	const texts = [...new Set(request.query("live"))];
	if (texts.length > 0 && !served) {
		throw invalidRequest("This stream follows no live query.");
	}
	return texts.map((text) => {
		const at = text.indexOf(":");
		const name = at < 0 ? text : text.slice(0, at);
		let input: unknown = {};
		try {
			if (at >= 0) input = JSON.parse(text.slice(at + 1));
		} catch {
			input = undefined;
		}
		if (name === "" || !isObject(input)) {
			throw invalidRequest(
				'A live query is "?live=Name", or "?live=Name:{…}" with its input as JSON.',
			);
		}
		return { text, name, input };
	});
}

/** The topics `request` asks for, each once, beside `queries` live queries. */
function topicsOf(
	request: StreamRequest,
	maxTopics: number,
	queries: number,
): string[] {
	const topics = [...new Set(request.query("topic"))];
	const reason =
		(topics.length === 0 && queries === 0) || topics.includes("")
			? 'Name what to follow: "?topic=…", once for each topic.'
			: topics.length + queries > maxTopics
				? `A stream follows at most ${maxTopics} topics.`
				: topics.some(isLongTopic)
					? `A topic has at most ${MAX_TOPIC_BYTES} bytes.`
					: undefined;
	if (reason === undefined) return topics;
	throw invalidRequest(reason);
}

function streamOf(
	options: SseOptions,
	hub: WsHub,
	stored: StoredEvents | undefined,
	authorize: TopicAuthorizer | undefined,
	statuses: OutputStatuses,
): StageStream {
	const { path, publisher, access = {}, headers = [] } = options;
	const limits = { ...LIMITS, ...options };
	const mayFollow = topicGateOf(options.topics, authorize);
	const queue =
		typeof options.resume === "object" ? options.resume.queue : undefined;
	const followQuery = options.live
		? liveQueriesOf(options.live, {
				checkMs: limits.checkSeconds * 1000,
				statuses,
			})
		: undefined;
	const byCaller = new Map<string, number>();
	let open = 0;
	let last: Written | undefined;

	/** Counts a stream of `caller`, before anything is awaited; what it gives uncounts it, once. */
	const reserve = (caller: Principal | null): (() => void) => {
		const subject = caller?.subject;
		const held = subject === undefined ? 0 : (byCaller.get(subject) ?? 0);
		if (held >= limits.maxStreamsPerCaller) {
			throw new SseStreamLimit({
				source: "sse",
				details: { limit: limits.maxStreamsPerCaller },
			});
		}
		if (open >= limits.maxStreams) throw new SseStreamsFull({ source: "sse" });
		open += 1;
		if (subject !== undefined) byCaller.set(subject, held + 1);
		let counted = true;
		return () => {
			if (!counted) return;
			counted = false;
			open -= 1;
			if (subject === undefined) return;
			const left = (byCaller.get(subject) ?? 1) - 1;
			if (left > 0) byCaller.set(subject, left);
			else byCaller.delete(subject);
		};
	};

	/** The first of `topics` that `caller` may not follow. */
	const refusedOf = async (
		topics: readonly string[],
		values: WsValues,
		{ principal }: StreamCaller,
	): Promise<string | undefined> => {
		const allowed = await within(
			ANSWER_MS,
			Promise.all(topics.map((topic) => mayFollow(topic, values, principal))),
		);
		return topics.find((_, index) => allowed[index] !== true);
	};

	const start = async (
		request: StreamRequest,
		uncount: () => void,
		topics: readonly string[],
		queries: readonly AskedQuery[],
	): Promise<ReadableStream<Uint8Array>> => {
		const { caller } = request;
		const values: WsValues = Object.fromEntries(
			headers.map((name) => [
				name.toLowerCase(),
				request.header(name.toLowerCase()),
			]),
		);
		const refused = await refusedOf(topics, values, caller);
		if (refused !== undefined) {
			throw new WsTopicForbidden({
				source: "sse",
				details: { topic: refused },
			});
		}

		if (request.signal?.aborted) throw clientGone();
		const over = new AbortController();
		let stopExpiry = () => {};
		let stopChecks = () => {};
		const followed: Awaited<ReturnType<NonNullable<typeof followQuery>>>[] = [];
		const body = queueOf({
			maxBytes: limits.maxQueueBytes,
			keepAliveMs: limits.keepAliveSeconds * 1000,
			released: () => {
				over.abort();
				stopExpiry();
				stopChecks();
				for (const topic of topics) hub.unsubscribe(topic, socket);
				for (const query of followed) query.stop();
				uncount();
			},
		});

		const expireIn = (ms: number | undefined) => {
			stopExpiry();
			if (ms === undefined || body.over) return;
			// A later date than a timer takes is looked at again by the checks.
			stopExpiry = after(Math.min(ms, MAX_TIMER_MS), () => {
				if (ms <= MAX_TIMER_MS) body.end("expired");
			});
		};
		const stillMay = async (): Promise<boolean> => {
			try {
				const now = await request.again();
				if (now.principal?.subject !== caller.principal?.subject) return false;
				if ((await refusedOf(topics, values, now)) !== undefined) return false;
				expireIn(now.expiresIn);
				return true;
			} catch {
				return false;
			}
		};
		const checkLater = () => {
			const ms = limits.checkSeconds * 1000;
			stopChecks = after(ms, () => {
				// An answer that does not come is no permission either.
				stopChecks = after(ms, () => body.end("forbidden"));
				void stillMay().then((may) => {
					if (body.over) return;
					stopChecks();
					if (may) checkLater();
					else body.end("forbidden");
				});
			});
		};

		/** What was sent from the outbox, which the hub may send too. */
		const replayed = new Set<string>();
		/** What the hub sends while the outbox is read, for after it. */
		let held: Written[] | undefined = [];
		let heldBytes = 0;
		let sent: Written | undefined;
		const socket: WsSocket = {
			send(text) {
				if (body.over) return;
				// One text for every stream; again, it is another event.
				if (last?.text !== text || last === sent) last = writtenPush(text);
				const event = last;
				sent = event;
				if (held === undefined) {
					if (!replayed.has(event.id)) body.push(event.frame);
					return;
				}
				heldBytes += event.frame.byteLength;
				if (heldBytes > limits.maxQueueBytes) body.end("slow");
				else held.push(event);
			},
		};
		request.signal?.addEventListener("abort", body.release);
		try {
			expireIn(caller.expiresIn);
			checkLater();
			for (const topic of topics) hub.subscribe(topic, socket);
			const changed = (text: string) =>
				body.push(
					encoder.encode(
						eventStreamFrame({
							event: "live",
							data: JSON.stringify({ live: text }),
						}),
					),
				);
			const follow = async ({ text, name, input }: AskedQuery) => {
				const asked = request.operation(name);
				if (asked?.operation.live === undefined || !followQuery) {
					throw invalidRequest(`"${name}" is not a live query.`);
				}
				const { operation } = asked;
				const read = (again: boolean) => asked.read(input, { again });
				const of = await topicsFor(operation, input, () => read(false));
				const query = await followQuery(hub, {
					operation,
					topics: of,
					read,
					signal: over.signal,
					told: async () => {
						const now = await request.again();
						return isTold(operation, of, (topic) =>
							mayFollow(topic, values, now.principal),
						);
					},
					changed: () => changed(text),
					ended: (reason) => body.end(reason),
				});
				followed.push(query);
				if (body.over) query.stop();
			};
			// Together: each may wait for the hub, and for its turn to be read.
			await Promise.all(queries.map(follow));

			const from = request.header("last-event-id");
			const found =
				stored === undefined ||
				from === undefined ||
				topics.length === 0 ||
				!EVENT_ID.test(from) ||
				!(await hears(hub))
					? undefined
					: await stored.after({
							id: from,
							publisher,
							...(queue === undefined ? {} : { queue }),
							topics: new Set(topics),
						});
			const missed = found?.map(({ id, topic, event }) => {
				const data = JSON.stringify({ topic, event });
				return written(id, data, data);
			});
			const size = (events: readonly Written[]) =>
				events.reduce((sum, { frame }) => sum + frame.byteLength, 0);
			// More than the queue takes would end every stream that asks for it.
			const resumes =
				missed !== undefined &&
				size(missed) + heldBytes < limits.maxQueueBytes / 2;
			if (!resumes) {
				// An id before the first event: who reconnects then says so.
				const id = crypto.randomUUID();
				body.push(
					encoder.encode(
						from === undefined || from === ""
							? eventStreamFrame({ id })
							: eventStreamFrame({ id, event: "reset", data: "{}" }),
					),
				);
			} else body.push(encoder.encode(eventStreamComment()));
			for (const event of resumes ? missed : []) {
				replayed.add(event.id);
				body.push(event.frame);
			}
			for (const event of held) {
				if (!replayed.has(event.id)) body.push(event.frame);
			}
			held = undefined;
			// Who comes back reads again: nobody knows what they missed.
			if (from) for (const { text } of queries) changed(text);
			for (const query of followed) query.start();
			body.start();
			return body.stream;
		} catch (error) {
			body.release();
			// Nobody reads the answer: it is not a failure of the server.
			throw request.signal?.aborted ? clientGone() : error;
		}
	};

	return {
		path,
		operation: Object.freeze({
			kind: "operation" as const,
			version: 1 as const,
			id: operationNameOf(path),
			command: "",
			name: operationNameOf(path),
			useCase: "",
			description:
				"The events of the topics asked for, as they are published. Ends when the caller may no longer follow them.",
			tags: [],
			deprecated: false,
			input: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			errors: [
				InvalidSseRequest,
				WsTopicForbidden,
				SseStreamLimit,
				SseStreamsFull,
			],
			access,
			meta: {},
			invoke: () => Promise.reject(new Error("A stream is not called.")),
		}),
		statuses: {
			InvalidSseRequest: 400,
			WsTopicForbidden: 403,
			SseStreamLimit: 429,
			SseStreamsFull: 503,
		},
		query: {
			topic: {
				description: "A topic to follow, once for each.",
				required: followQuery === undefined,
			},
			...(followQuery === undefined
				? {}
				: {
						live: {
							description:
								'A live query to follow, once for each: its use case and its input as JSON, `ListOrders:{"status":"open"}`.',
						},
					}),
		},
		async open(request) {
			const queries = queriesOf(request, followQuery !== undefined);
			const topics = topicsOf(request, limits.maxTopics, queries.length);
			const uncount = reserve(request.caller.principal);
			try {
				return await start(request, uncount, topics, queries);
			} catch (error) {
				uncount();
				throw error;
			}
		},
	};
}

/**
 * A stage, before a sink that serves HTTP (`hono`, `fastify`, `express`,
 * `elysia`), that adds `GET {path}?topic=…`: a stream of server-sent events
 * with each event published to the topics, which any `EventSource` reads. The
 * operations of the output are left as they are.
 *
 * - The caller is authenticated by the sink, as for an operation, and each
 *   topic by `topics` and `authorize`, as in a WebSocket session: a refused
 *   one is a 403, and no stream.
 * - The events come from the hub under `publisher`: with `redisHub`, those of
 *   any process.
 * - Each event has an id and `{ topic, event }` as its data. With `resume`, a
 *   client that reconnects gets what it missed from the outbox; an event
 *   `reset` says that something may be missing, and to read the state again.
 * - An event `end` says why the server ended the stream (`SseEndReason`): the
 *   token expired, the caller may no longer follow a topic (asked again every
 *   `checkSeconds`), or the reader is too slow.
 * - With `live`, `?live=ListOrders:{"status":"open"}` follows a query with
 *   `live`: the server calls it as this caller does, reads it again after an
 *   event of its topics, and sends an event `live` only when the answer is
 *   another one. The client then reads it by the normal call.
 *
 * Experimental.
 */
export const sse = transformOf<SseOptions, SseHooks>({
	name: "sse",
	validate,
	apply: (operation, options) => {
		if (options.live) checkLiveInputs([operation], "sse");
		return operation;
	},
	stream: (options, { publishers, storedEvents, output }, hooks) => {
		const invalid = (reason: string) =>
			new InvalidOutputStage({ source: "sse", details: { reason } });
		const { publisher, resume = false } = options;
		const hub =
			publishers !== undefined && Object.hasOwn(publishers, publisher)
				? publishers[publisher]
				: undefined;
		if (!isHub(hub)) {
			throw invalid(
				`sse.publisher "${publisher}" is not a hub: put one, such as wsHub(), under that key in the publishers of the application that serves the output.`,
			);
		}
		if (resume !== false && storedEvents === undefined) {
			throw invalid(
				"sse.resume reads what was missed from the outbox, and the application has no delivery: add it and outboxEvents, or leave resume out.",
			);
		}
		return streamOf(
			options,
			hub,
			resume === false ? undefined : storedEvents,
			hooks?.authorize,
			output.statuses,
		);
	},
});
