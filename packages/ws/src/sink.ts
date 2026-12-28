import {
	Exception,
	InvalidOutputStage,
	type Principal,
	toOpenAPI,
	UseCaseLimitReached,
} from "@afora/core";
import {
	type Authenticator,
	coerceTextValues,
	type OperationDescriptor,
	outputValueOf,
	type Problem,
	problemOf,
	sinkOf,
	stageCatalogOf,
	statusOf,
} from "@afora/core/adapters";
import { uncountedCallOf } from "@afora/core/experimental";
import {
	InvalidLiveQuery,
	InvalidWsMessage,
	RoomForbidden,
	WsSubscriptionsUnavailable,
	WsTopicForbidden,
} from "./exceptions";
import type { WsHub, WsSocket } from "./hub";
import {
	checkLiveInputs,
	isTold,
	type LiveOptions,
	liveProblem,
	liveQueriesOf,
	topicsFor,
	within,
} from "./live";
import {
	parseWsMessage,
	type WsLivePush,
	type WsPart,
	type WsReply,
	type WsRequest,
	type WsRequestId,
	type WsRoomEnd,
} from "./protocol";
import { type RoomRequest, roomSessionsOf } from "./room-session";
import { type Rooms, roomsHostOf } from "./rooms";
import { sse } from "./sse";
import { after } from "./timer";
import { areTopicPatterns, type TopicAuthorizer, topicGateOf } from "./topics";

/** The options of the `websocket` sink. JSON, so the stage can live in an `afora.json`. */
export interface WebSocketOptions {
	/** Operation ids to serve (`"Posts.create"`); every operation when omitted. */
	readonly include?: readonly string[];
	/**
	 * The context of an operation, by key: `{ token: "authorization" }` fills
	 * `context.token` from the value named `authorization` of the session (or
	 * of `handle`). A missing value leaves the key out.
	 */
	readonly context?: { readonly [contextKey: string]: string };
	/**
	 * The topics a session may subscribe to: names or patterns where `*` is
	 * one segment between `/` (`"posts/*"`). Without it, every subscription
	 * is refused.
	 */
	readonly subscriptions?: { readonly topics: readonly string[] };
	/**
	 * Lets a session follow live queries, `{ live: "ListOrders", input }`: it is
	 * sent `{ live }` when the answer of its caller changed.
	 *
	 * @default false
	 */
	readonly live?: boolean | LiveOptions;
	/** The largest message read, in bytes. 1 MiB by default. */
	readonly maxMessageBytes?: number;
	/**
	 * The most calls with `parts` one session runs at once, from 1 to 1000;
	 * past it a call is a 429 problem. A cancelled one counts until its
	 * generator settles.
	 *
	 * @default 32
	 */
	readonly maxStreams?: number;
	/** Adds the `trace` to problems and the real `detail` to 5xx ones. Off by default. */
	readonly debug?: boolean;
}

/** Text values the context is read from: headers of the upgrade, a token, a user id. */
export type WsValues = Readonly<Record<string, string | undefined>>;

/** What the `websocket` sink takes that JSON cannot hold: `websocket(options, hooks)`. */
export interface WebSocketHooks {
	/**
	 * Who calls an operation: `request.header(name)` reads the values of the
	 * session. Asked for each call of an operation with an `access` other
	 * than `public`, unless the session was opened with a `principal`;
	 * without either, those operations answer a 401 problem.
	 */
	readonly authenticator?: Authenticator;
	/**
	 * The rooms its sessions may join, of `roomsOf`. Without it, every room is
	 * refused.
	 */
	readonly rooms?: Rooms;
}

/** What a session is opened with. */
export interface WsSessionOptions {
	/** The values the `context` option reads, e.g. from the headers of the upgrade request. */
	readonly values?: WsValues;
	/**
	 * Who the socket belongs to, when the upgrade already authenticated it:
	 * used for every call of the session. `null` is an anonymous caller.
	 */
	readonly principal?: Principal | null;
	/** Where subscriptions go; without it, a subscription is a 501 problem. */
	readonly hub?: WsHub;
	/**
	 * A check after the topics of the options, such as ownership: a topic it
	 * refuses is a 403 problem. All topics the options allow by default. It is
	 * given the `principal` of the session, so one function can also be that of
	 * `sse`.
	 */
	readonly authorize?: TopicAuthorizer;
}

/** One connection: what to do with each message, and when it closes. */
export interface WsSession {
	/** Reads a message and sends the reply to the socket; never throws. */
	message(data: string | ArrayBuffer | Uint8Array): Promise<void>;
	/** Leaves every topic and room; later messages are ignored. */
	close(): void;
	/**
	 * Says that the client is there, as each of its messages does: call it when
	 * the socket answers a ping. One that says nothing leaves its rooms.
	 */
	alive(): void;
	/** The topics the session is subscribed to. */
	readonly topics: readonly string[];
}

/** One operation the endpoint serves. */
export interface WsOperation {
	/** The operation id, what `op` names. */
	readonly id: string;
	readonly description?: string;
	/** JSON Schema of the input. */
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** What the `websocket` sink builds. */
export interface WebSocketEndpoint {
	readonly operations: readonly WsOperation[];
	/**
	 * The reply to one message, with no connection: a call of an operation.
	 * A subscription is a 501 problem here. Never throws.
	 */
	handle(
		message: string | ArrayBuffer | Uint8Array | object,
		extra?: {
			readonly values?: WsValues;
			readonly principal?: Principal | null;
		},
	): Promise<WsReply>;
	/** A session for one socket, with subscriptions when given a hub. */
	session(socket: WsSocket, options?: WsSessionOptions): WsSession;
}

type Obj = Record<string, unknown>;

/** What a session hands a call: the signal that stops it, and what takes its parts. */
interface Taking {
	readonly signal: AbortSignal;
	readonly onPart?: (part: unknown) => Promise<void>;
	readonly onAbandoned?: (closing: Promise<void>) => void;
}

function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validate(options: WebSocketOptions): string | undefined {
	const given = options as unknown as Obj;
	for (const key of Object.keys(given)) {
		if (
			![
				"include",
				"context",
				"subscriptions",
				"live",
				"maxMessageBytes",
				"maxStreams",
				"debug",
			].includes(key)
		) {
			return `websocket has no option "${key}".`;
		}
	}
	const { include, context, subscriptions, maxMessageBytes, debug } = given;
	const { maxStreams } = given;
	if (
		maxStreams !== undefined &&
		(!Number.isInteger(maxStreams) ||
			(maxStreams as number) < 1 ||
			(maxStreams as number) > 1000)
	) {
		return "Expected websocket.maxStreams to be a whole number from 1 to 1000.";
	}
	if (
		include !== undefined &&
		(!Array.isArray(include) ||
			include.some((id) => typeof id !== "string" || id === ""))
	) {
		return "Expected websocket.include to be a list of operation ids.";
	}
	if (context !== undefined) {
		if (!isObject(context))
			return "Expected websocket.context to be an object.";
		for (const [key, name] of Object.entries(context)) {
			if (typeof name !== "string" || name === "") {
				return `Expected websocket.context["${key}"] to be a value name.`;
			}
		}
	}
	if (subscriptions !== undefined) {
		if (
			!isObject(subscriptions) ||
			Object.keys(subscriptions).some((key) => key !== "topics") ||
			!areTopicPatterns(subscriptions.topics)
		) {
			return 'Expected websocket.subscriptions to be { "topics": ["posts/*", ...] }, with no empty segment.';
		}
	}
	const liveIssue = liveProblem(given.live, "websocket");
	if (liveIssue !== undefined) return liveIssue;
	if (
		maxMessageBytes !== undefined &&
		(!Number.isInteger(maxMessageBytes) || (maxMessageBytes as number) < 1)
	) {
		return "Expected websocket.maxMessageBytes to be a whole number of bytes, 1 or more.";
	}
	if (debug !== undefined && typeof debug !== "boolean") {
		return "Expected websocket.debug to be a boolean.";
	}
	return undefined;
}

/**
 * The most topics one session holds. A pattern such as `posts/*` matches
 * endless topics, and each held topic costs memory in the session and the
 * hub; a client follows tens of topics, so 1000 leaves room for a dashboard
 * while keeping a socket's share of the hub bounded.
 */
const MAX_SESSION_TOPICS = 1000;
/** The most live queries one session follows: each is read again after its events. */
const MAX_SESSION_QUERIES = 100;
/** An `authorize` that takes longer has failed. */
const AUTHORIZE_MS = 30_000;
/** How often a followed query is read with no event. */
const CHECK_MS = 60_000;

/**
 * The most bytes a socket holds unsent before the next part of a call waits:
 * what one slow client makes the process keep.
 */
const MAX_BUFFERED = 1_048_576;

/** How a socket says what it has not sent: Bun by a method, others by a property. */
interface Buffering {
	getBufferedAmount?(): number;
	readonly bufferedAmount?: number;
	/** The socket of the runtime, under that of an adapter such as Hono's. */
	readonly raw?: Buffering;
}

/** The bytes `socket` has not sent yet; 0 where it does not say. */
function bufferedOf(socket: WsSocket): number {
	const given = socket as WsSocket & Buffering;
	const of: Buffering = given.raw ?? given;
	return of.getBufferedAmount?.() ?? of.bufferedAmount ?? 0;
}

/**
 * Resolves once `socket` holds little enough unsent, or `signal` is aborted.
 * Never at once: a cancel, or the close, has to be heard from a generator
 * that does not wait for anything.
 */
async function drained(socket: WsSocket, signal: AbortSignal): Promise<void> {
	let wait = 0;
	do {
		await new Promise<void>((resolve) => after(wait, resolve));
		wait = Math.min(Math.max(1, wait * 2), 100);
	} while (!signal.aborted && bufferedOf(socket) > MAX_BUFFERED);
}

const ROOM_STATUSES: Readonly<Record<string, number>> = {
	RoomForbidden: 403,
	NotInRoom: 409,
	InvalidRoomState: 400,
	RoomLimitReached: 429,
};
const statusOfRoom = (error: unknown): number =>
	(error instanceof Exception ? ROOM_STATUSES[error.name] : undefined) ?? 500;
/** The room a request is about: its one key that is neither `id` nor `state`. */
const roomOf = ({ id: _, ...request }: RoomRequest): string =>
	String(Object.entries(request).find(([key]) => key !== "state")?.[1] ?? "");

/** A subscribe that waits for `authorize`; `left` once an unsubscribe came after it. */
interface Pending {
	left: boolean;
	/** Settles once its reply was sent. */
	replied?: Promise<unknown>;
}

/**
 * Serves the operations over WebSocket messages, on any runtime: the sink
 * builds an endpoint, and a few lines of the runtime's WebSocket feed it
 * (see the README for Bun, Hono and Workers).
 *
 * - A request is `{ id?, op, input? }`, with `op` an operation id. The reply
 *   is `{ id, value }` (`outputValueOf`: sensitive values masked) or
 *   `{ id, problem }`, the `problemOf` of the error with the status of
 *   `statusOf` (the output `statuses` first); invalid input is a 400 with
 *   `issues`, an unknown `op` a 404, a message that is not a frame a 400
 *   `InvalidWsMessage`. `id` is the request's, or `null`.
 * - An operation with an `access` checks the caller before it runs (a 401
 *   or 403 problem): the `principal` the session was opened with, else the
 *   `authenticator` hook; with neither it always answers 401.
 * - `parts: true`, beside `op` and with an `id`, asks for the parts of an
 *   operation that answers in them: `{ id, part }` for each, masked, then
 *   the reply. The next part waits while the socket holds over 1 MiB unsent,
 *   where it says so (`getBufferedAmount`, `bufferedAmount`). `{ cancel: id }`
 *   aborts that call, which ends with a 499 `CallAborted`, and closing the
 *   session aborts every call. Experimental.
 * - `idempotencyKey`, beside `op`, is the key of a call to an `idempotent`
 *   operation: a repeat gets the stored answer. A 400 for any other one.
 * - The context comes from the values of the session through the `context`
 *   option; richer rules, such as authentication, are a `transform` stage.
 * - In a session with a hub, `{ id?, subscribe: topic }` subscribes the
 *   socket (`{ id, subscribed }`) when `subscriptions.topics` and
 *   `authorize` allow it and the session holds fewer than 1000 topics
 *   (a 403 `WsTopicForbidden` otherwise), and
 *   `{ id?, unsubscribe }` leaves the topic. A topic over 512 bytes (UTF-8)
 *   is a 400 `InvalidWsMessage`, before the topics and `authorize`. The hub then sends
 *   `{ topic, event }` for each event published to the topic.
 * - With the option `live`, `{ id?, live: "ListOrders", input? }` follows a
 *   query with `live` (`{ id, live: key }`), called as this session calls it.
 *   `{ live: key }` then says that its answer changed, to read it again;
 *   `{ live: key, end }` that it is no longer followed, and
 *   `{ id?, unfollow: key }` leaves it.
 * - With the hook `rooms`, `{ id?, join: "docs/42", state? }` joins a room its
 *   caller has access to, `update`, `leave` and `stay` go on from there, and
 *   `presence` and `count` read one; `roomsOf` says the rest.
 */
export const websocket = sinkOf<
	WebSocketEndpoint,
	WebSocketOptions,
	WebSocketHooks
>({
	name: "websocket",
	validate,
	build: (operations, options, { output }, hooks) => {
		const authenticator = hooks?.authenticator;
		const mapping = options.context ?? {};
		const include = options.include;
		const patterns = options.subscriptions?.topics ?? [];
		const maxBytes = options.maxMessageBytes ?? 1_048_576;
		const maxStreams = options.maxStreams ?? 32;
		const debug = options.debug === true;
		if (include) {
			const known = new Set(operations.map((operation) => operation.id));
			const unknown = include.find((id) => !known.has(id));
			if (unknown !== undefined) {
				throw new InvalidOutputStage({
					source: "websocket",
					details: {
						reason: `websocket.include names "${unknown}", which is not an operation.`,
					},
				});
			}
		}
		const served = new Map<string, OperationDescriptor>();
		for (const operation of operations) {
			if (!include || include.includes(operation.id)) {
				served.set(operation.id, operation);
			}
		}

		if (options.live) checkLiveInputs(served.values(), "websocket");
		const followQuery = options.live
			? liveQueriesOf(options.live, {
					checkMs: CHECK_MS,
					statuses: output.statuses,
				})
			: undefined;

		// The output `statuses` first, as for a call; `fallback` otherwise.
		const problem = (error: unknown, fallback: number): Problem => {
			const status =
				error instanceof Exception && Object.hasOwn(output.statuses, error.name)
					? (output.statuses[error.name] as number)
					: fallback;
			return problemOf(error, { status, debug, statuses: output.statuses });
		};

		const call = async (
			request: Extract<WsRequest, { op: string }>,
			id: WsRequestId | null,
			values: WsValues,
			known?: Principal | null,
			taking?: Taking,
		): Promise<WsReply> => {
			const operation = served.get(request.op);
			if (!operation) {
				return {
					id,
					problem: {
						type: "urn:afora:exception:NotFound",
						title: "NotFound",
						status: 404,
						detail: `Unknown operation "${request.op}".`,
					},
				};
			}
			const { idempotencyKey } = request;
			if (idempotencyKey !== undefined && operation.idempotent !== true) {
				const reason = `"${request.op}" takes no "idempotencyKey": it is not idempotent.`;
				return {
					id,
					problem: problem(
						new InvalidWsMessage({ source: "websocket", details: { reason } }),
						400,
					),
				};
			}
			try {
				const value = await run(
					operation,
					request.input,
					values,
					known,
					idempotencyKey,
					false,
					taking,
				);
				return { id, value };
			} catch (error) {
				return { id, problem: problemOfCall(error, operation) };
			}
		};

		const problemOfCall = (error: unknown, operation: OperationDescriptor) =>
			problemOf(error, {
				status: statusOf(error, operation, output.statuses),
				debug,
				statuses: output.statuses,
				operation,
			});

		/** Who calls an operation that asks for it. */
		const callerOf = async (
			operation: OperationDescriptor,
			values: WsValues,
			known: Principal | null | undefined,
		): Promise<Principal | null> =>
			known !== undefined
				? known
				: authenticator
					? authenticator({
							header: (name) => values[name],
							cookie: () => undefined,
							operation,
						})
					: null;

		/** Calls `operation` as whoever the values and `known` say, or rejects. */
		const run = async (
			operation: OperationDescriptor,
			input: unknown,
			values: WsValues,
			known: Principal | null | undefined,
			idempotencyKey?: string,
			again = false,
			taking?: Taking,
		): Promise<unknown> => {
			const options_: {
				context?: unknown;
				principal?: Principal | null;
				idempotencyKey?: string;
				onPart?: Taking["onPart"];
				signal?: AbortSignal;
				onAbandoned?: Taking["onAbandoned"];
			} = {
				...taking,
				...(idempotencyKey === undefined ? {} : { idempotencyKey }),
			};
			if (operation.context) {
				const raw: Record<string, string | undefined> = {};
				for (const key of Object.keys(operation.context.properties)) {
					const source = mapping[key];
					raw[key] = source === undefined ? undefined : values[source];
				}
				options_.context = coerceTextValues(operation.context, raw);
			}
			if (operation.access && operation.access.public !== true) {
				options_.principal = await callerOf(operation, values, known);
			}
			const response = await operation.invoke(
				input ?? {},
				again ? uncountedCallOf(options_) : options_,
			);
			return outputValueOf(response) ?? null;
		};

		const rooms = hooks?.rooms;
		const host = roomsHostOf(rooms);
		if (rooms !== undefined && !host) {
			throw new InvalidOutputStage({
				source: "websocket",
				details: { reason: "Expected the hook rooms to be made by roomsOf." },
			});
		}
		const roomSession =
			host &&
			roomSessionsOf(host, host.bind(operations), {
				principalOf: async (operation, values, known) =>
					operation?.access && operation.access.public !== true
						? callerOf(operation, values, known)
						: (known ?? null),
				run: (operation, input, values, principal, again) =>
					run(operation, input, values, principal, undefined, again),
				mapped: (key, values) => {
					const source = mapping[key];
					return source === undefined ? undefined : values[source];
				},
				problem: (error, operation) =>
					operation
						? problemOfCall(error, operation)
						: problem(error, statusOfRoom(error)),
				statuses: output.statuses,
			});

		const read = (
			data: string | ArrayBuffer | Uint8Array | object,
		):
			| { readonly request: WsRequest; readonly id: WsRequestId | null }
			| { readonly reply: WsReply } => {
			const parsed = parseWsMessage(data, maxBytes);
			if ("failure" in parsed) {
				const { reason, id } = parsed.failure;
				return {
					reply: {
						id,
						problem: problem(
							new InvalidWsMessage({
								source: "websocket",
								details: { reason },
							}),
							400,
						),
					},
				};
			}
			return { request: parsed.request, id: parsed.request.id ?? null };
		};

		const unavailable = (id: WsRequestId | null): WsReply => ({
			id,
			problem: problem(
				new WsSubscriptionsUnavailable({ source: "websocket" }),
				501,
			),
		});

		const handle: WebSocketEndpoint["handle"] = async (message, extra) => {
			try {
				const read_ = read(message);
				if ("reply" in read_) return read_.reply;
				const { request, id } = read_;
				// With no connection there is nowhere to send parts: the value alone.
				if ("op" in request)
					return await call(request, id, extra?.values ?? {}, extra?.principal);
				return unavailable(id);
			} catch (error) {
				return { id: null, problem: problem(error, 500) };
			}
		};

		const session: WebSocketEndpoint["session"] = (
			socket,
			sessionOptions = {},
		) => {
			const { hub, authorize } = sessionOptions;
			const values = sessionOptions.values ?? {};
			const mayFollow = topicGateOf(patterns, authorize);
			const topics = new Set<string>();
			/** What stops each followed query, by its key; `undefined` while it opens. */
			const queries = new Map<string, (() => void) | undefined>();
			let keys = 0;
			/** The subscribes `authorize` has not answered, by topic. */
			const pending = new Map<string, Set<Pending>>();
			let closed = false;
			/** Says that the session is gone to the queries it opens and follows. */
			const over = new AbortController();
			/** The calls with `parts`, by their id, and how many others each id has. */
			const streaming = new Map<WsRequestId, AbortController>();
			const calling = new Map<WsRequestId, number>();
			/** The calls with `parts` whose generator has not settled. */
			let generating = 0;
			const send = (
				reply: WsReply | WsLivePush | WsRoomEnd | WsPart | string,
			) => {
				if (closed) return;
				try {
					socket.send(
						typeof reply === "string" ? reply : JSON.stringify(reply),
					);
				} catch {
					// The socket is gone: nothing to answer.
				}
			};

			const inRooms = roomSession?.({
				values,
				known: sessionOptions.principal,
				authorize,
				signal: over.signal,
				send,
			});

			const subscribe = async (
				topic: string,
				id: WsRequestId | null,
			): Promise<WsReply> => {
				if (!hub) return unavailable(id);
				const answer = mayFollow(topic, values, sessionOptions.principal);
				let allowed: boolean;
				let left = false;
				if (typeof answer === "boolean") allowed = answer;
				else {
					const asked: Pending = { left: false };
					const waiting = pending.get(topic) ?? new Set();
					pending.set(topic, waiting.add(asked));
					try {
						allowed = await within(AUTHORIZE_MS, answer);
					} finally {
						waiting.delete(asked);
						if (waiting.size === 0) pending.delete(topic);
					}
					left = asked.left;
				}
				// Checked after `authorize`, so subscriptions awaiting it at once
				// cannot pass the limit together; a held topic does not count twice.
				const full = !topics.has(topic) && topics.size >= MAX_SESSION_TOPICS;
				if (!allowed || full) {
					return {
						id,
						problem: problem(
							new WsTopicForbidden({ source: "websocket", details: { topic } }),
							403,
						),
					};
				}
				if (closed || left) return { id, subscribed: topic };
				hub.subscribe(topic, socket);
				topics.add(topic);
				return { id, subscribed: topic };
			};

			const follow = async (
				{ live: name, input }: Extract<WsRequest, { live: string }>,
				id: WsRequestId | null,
			): Promise<void> => {
				if (!hub) return send(unavailable(id));
				const operation =
					served.get(name) ??
					[...served.values()].find(({ useCase }) => useCase === name);
				const reason =
					operation?.live === undefined || !followQuery
						? `"${name}" is not a live query.`
						: queries.size >= MAX_SESSION_QUERIES
							? `A session follows at most ${MAX_SESSION_QUERIES} live queries.`
							: undefined;
				if (!operation || !followQuery || reason !== undefined) {
					const error = new InvalidLiveQuery({
						source: "websocket",
						details: { reason: reason ?? "" },
					});
					return send({ id, problem: problem(error, 400) });
				}
				const { principal } = sessionOptions;
				const read = (again: boolean) =>
					run(operation, input, values, principal, undefined, again);
				const key = String(++keys);
				queries.set(key, undefined);
				try {
					const of = await topicsFor(operation, input ?? {}, () => read(false));
					const query = await followQuery(hub, {
						operation,
						topics: of,
						read,
						signal: over.signal,
						told: () =>
							isTold(operation, of, (topic) =>
								mayFollow(topic, values, principal),
							),
						changed: () => send({ live: key }),
						ended: (end) => {
							queries.delete(key);
							send({ live: key, end });
						},
					});
					if (closed) return query.stop();
					queries.set(key, query.stop);
					send({ id, live: key });
					query.start();
				} catch (error) {
					queries.delete(key);
					if (closed) return;
					send({ id, problem: problemOfCall(error, operation) });
				}
			};

			/** A call of an operation, whose parts are sent when it asks for them. */
			const answer = async (
				request: Extract<WsRequest, { op: string }>,
				id: WsRequestId | null,
			): Promise<void> => {
				const { principal } = sessionOptions;
				const asks = request.parts === true;
				if (id !== null && (streaming.has(id) || (asks && calling.has(id)))) {
					const reason = "A call with this id is still running.";
					return send({
						id,
						problem: problem(
							new InvalidWsMessage({
								source: "websocket",
								details: { reason },
							}),
							400,
						),
					});
				}
				if (!asks || id === null) {
					if (id !== null) calling.set(id, (calling.get(id) ?? 0) + 1);
					try {
						return send(
							await call(request, id, values, principal, {
								signal: over.signal,
							}),
						);
					} finally {
						const others = (id === null ? 0 : (calling.get(id) ?? 0)) - 1;
						if (others > 0) calling.set(id as WsRequestId, others);
						else if (id !== null) calling.delete(id);
					}
				}
				if (generating >= maxStreams) {
					return send({
						id,
						problem: problemOf(
							new UseCaseLimitReached({
								source: "websocket",
								details: { code: "limit_reached", retryAfter: 1 },
							}),
							{ status: 429, debug },
						),
					});
				}
				const aborter = new AbortController();
				const { signal } = aborter;
				streaming.set(id, aborter);
				generating++;
				let closing: Promise<void> | undefined;
				const release = () => {
					generating--;
				};
				try {
					const reply = await call(request, id, values, principal, {
						signal,
						onAbandoned: (left) => {
							closing = left;
						},
						onPart: async (part) => {
							signal.throwIfAborted();
							send({ id, part: outputValueOf(part) });
							await drained(socket, signal);
						},
					});
					send(reply);
				} finally {
					streaming.delete(id);
					if (closing === undefined) release();
					else void closing.then(release);
				}
			};

			return {
				async message(data) {
					if (closed) return;
					inRooms?.alive();
					try {
						const read_ = read(data);
						if ("reply" in read_) return send(read_.reply);
						const { request, id } = read_;
						if ("op" in request) return await answer(request, id);
						if ("cancel" in request) {
							streaming.get(request.cancel)?.abort();
							return;
						}
						if ("live" in request) return await follow(request, id);
						if ("unfollow" in request) {
							queries.get(request.unfollow)?.();
							queries.delete(request.unfollow);
							return send({ id, unfollowed: request.unfollow });
						}
						if ("subscribe" in request) {
							const replied = subscribe(request.subscribe, id).then(send);
							for (const asked of pending.get(request.subscribe) ?? []) {
								asked.replied ??= replied;
							}
							return await replied;
						}
						if (!("unsubscribe" in request)) {
							if (inRooms) return await inRooms.handle(request, id);
							const error = new RoomForbidden({
								source: "websocket",
								details: { room: roomOf(request) },
							});
							return send({ id, problem: problem(error, 403) });
						}
						if (!hub) return send(unavailable(id));
						const topic = request.unsubscribe;
						hub.unsubscribe(topic, socket);
						topics.delete(topic);
						const waiting = [...(pending.get(topic) ?? [])];
						for (const asked of waiting) asked.left = true;
						// The replies keep the order of the requests.
						await Promise.allSettled(waiting.map(({ replied }) => replied));
						return send({ id, unsubscribed: topic });
					} catch (error) {
						send({
							id: null,
							problem: problem(error, 500),
						});
					}
				},
				close() {
					if (closed) return;
					closed = true;
					over.abort();
					for (const aborter of streaming.values()) aborter.abort();
					for (const topic of topics) hub?.unsubscribe(topic, socket);
					topics.clear();
					for (const stop of queries.values()) stop?.();
					queries.clear();
					inRooms?.close();
				},
				alive() {
					inRooms?.alive();
				},
				get topics() {
					return [...topics];
				},
			};
		};

		return {
			operations: [...served.values()].map((operation) =>
				Object.freeze({
					id: operation.id,
					...(operation.description
						? { description: operation.description }
						: {}),
					inputSchema: toOpenAPI(operation.input, {
						input: true,
					}) as Readonly<Record<string, unknown>>,
				}),
			),
			handle,
			session,
		};
	},
});

/** The runtime catalog of this package: the stage names `websocket` and `sse`. */
export const WsStages = stageCatalogOf(websocket, sse);

/** The catalog entries codegen reads (`--stages @afora/ws`): `{ name, module, export, kind }`. */
export const stages = [
	{ name: "websocket", module: "@afora/ws", export: "websocket", kind: "sink" },
	{ name: "sse", module: "@afora/ws", export: "sse", kind: "transform" },
] as const;
