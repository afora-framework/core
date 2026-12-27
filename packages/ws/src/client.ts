/**
 * `@afora/ws/client`: the links a client made with `clientOf` follows live
 * queries over. It imports no module only a server runs. Experimental.
 */
import type { ContractProblem as Problem } from "@afora/core/client";
import type { LiveLink, LiveLinkRequest } from "@afora/core/experimental";

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as a problem document, or one made of `status`. */
function problemFrom(value: unknown, status: number | undefined): Problem {
	const known: Problem =
		isObject(value) &&
		typeof value.type === "string" &&
		typeof value.title === "string"
			? (value as unknown as Problem)
			: { type: "about:blank", title: "The live query was refused." };
	return status === undefined ? known : { ...known, status };
}

/** The options of `eventStreamLink`. */
export interface EventStreamLinkOptions {
	/** The `path` of the `sse` stage, after the base of the transport. */
	readonly path: string;
	/**
	 * How long the stream may say nothing, its comments included, before the
	 * connection is taken for lost: more than the `keepAliveSeconds` of the stage.
	 *
	 * @default 45000
	 */
	readonly idleMs?: number;
	/** The wait before a first reconnection, doubled for each that fails. @default 1000 */
	readonly retryMs?: number;
}

/** The longest frame kept while it is read. */
const MAX_FRAME = 1_048_576;

/**
 * Follows each live query over a stream of server-sent events, asked for with
 * the transport of the client: its headers go with it, so a token stays out of
 * the URL. The server needs the stage `sse` with `live: true`. Experimental.
 */
export function eventStreamLink({
	path,
	idleMs = 45_000,
	retryMs,
}: EventStreamLinkOptions): LiveLink {
	if (typeof path !== "string" || !path.startsWith("/")) {
		throw new TypeError(
			'Expected eventStreamLink.path to be a path such as "/events".',
		);
	}
	const follow = async (
		request: LiveLinkRequest,
	): Promise<Problem | undefined> => {
		const { contract, input, transport } = request;
		const asked = `${contract}:${JSON.stringify(input)}`;
		const response = await transport.send({
			contract,
			method: "GET",
			path: `${path}?live=${encodeURIComponent(asked)}`,
			headers: { accept: "text/event-stream, application/problem+json" },
			signal: request.signal,
		});
		const type = response.headers.get("content-type") ?? "";
		if (!response.ok || !type.includes("text/event-stream")) {
			const body = await response.json().catch(() => undefined);
			return problemFrom(body, response.ok ? undefined : response.status);
		}
		const reader = response.body?.getReader();
		if (!reader) return undefined;
		let idle: ReturnType<typeof setTimeout> | undefined;
		const leave = () => void reader.cancel().catch(() => {});
		request.signal.addEventListener("abort", leave);
		const decoder = new TextDecoder();
		let text = "";
		try {
			for (;;) {
				clearTimeout(idle);
				idle = setTimeout(leave, idleMs);
				const { done, value } = await reader.read();
				if (done || request.signal.aborted) return undefined;
				text += decoder.decode(value, { stream: true });
				for (;;) {
					const end = text.indexOf("\n\n");
					if (end < 0) break;
					const frame = text.slice(0, end);
					text = text.slice(end + 2);
					const event = /^event: ?(.*)$/m.exec(frame)?.[1];
					// The server says something once it follows the query.
					request.ready();
					if (event === "live") request.changed();
					if (event === "end") return undefined;
				}
				if (text.length > MAX_FRAME) return undefined;
			}
		} catch {
			// The connection broke: it is made again.
			return undefined;
		} finally {
			clearTimeout(idle);
			request.signal.removeEventListener("abort", leave);
			leave();
		}
	};
	return Object.freeze({
		follow,
		...(retryMs === undefined ? {} : { retryMs }),
	});
}

/** What a link needs of a WebSocket: that of the browser, of Bun, of Node or of `ws`. */
export interface ClientSocket {
	send(text: string): void;
	close(): void;
	addEventListener(
		type: "open" | "message" | "close" | "error",
		listener: (event: { readonly data?: unknown }) => void,
	): void;
}

/** The options of `webSocketLink`. */
export interface WebSocketLinkOptions {
	/** Opens a socket to the server, authenticated as the application does it. */
	readonly connect: () => ClientSocket;
	/**
	 * How long the socket may say nothing before the connection is taken for
	 * lost. Halfway, the link asks the server for a sign of life.
	 *
	 * @default 45000
	 */
	readonly idleMs?: number;
	/** The wait before a first reconnection, doubled for each that fails. @default 1000 */
	readonly retryMs?: number;
}

interface Follower {
	readonly request: LiveLinkRequest;
	readonly settle: (problem?: Problem) => void;
	/** No connection was made. */
	readonly fail: () => void;
	key?: string;
}

/**
 * Follows the live queries of a client over one WebSocket, opened for the
 * first and closed after the last. The server needs the sink `websocket` with
 * `live: true` and a session with a hub. Experimental.
 */
export function webSocketLink({
	connect,
	idleMs = 45_000,
	retryMs,
}: WebSocketLinkOptions): LiveLink {
	if (typeof connect !== "function") {
		throw new TypeError(
			"Expected webSocketLink.connect to be a function that opens a WebSocket.",
		);
	}
	const open = () => {
		const followers = new Map<string, Follower>();
		const byKey = new Map<string, Follower>();
		const waiting: string[] = [];
		const socket = connect();
		let ready = false;
		let lost = false;
		let ids = 0;
		const send = (message: object) => {
			const text = JSON.stringify(message);
			if (!ready) waiting.push(text);
			else if (!lost) socket.send(text);
		};
		let idle: ReturnType<typeof setTimeout> | undefined;
		const lose = () => {
			if (lost) return;
			lost = true;
			clearTimeout(idle);
			if (current === connection) current = undefined;
			for (const { settle, fail } of [...followers.values()]) {
				if (ready) settle();
				else fail();
			}
		};
		/** Waits for the server to say something, whatever it is. */
		const listen = () => {
			clearTimeout(idle);
			if (lost) return;
			idle = setTimeout(() => {
				// A key no query has: the server answers, and nothing changes.
				if (ready) send({ unfollow: "0" });
				idle = setTimeout(() => {
					lose();
					socket.close();
				}, idleMs / 2);
			}, idleMs / 2);
		};
		listen();
		const forget = (id: string) => {
			const follower = followers.get(id);
			followers.delete(id);
			if (follower?.key !== undefined) byKey.delete(follower.key);
			if (followers.size > 0 || lost) return;
			lose();
			socket.close();
		};
		socket.addEventListener("open", () => {
			ready = true;
			for (const text of waiting.splice(0)) socket.send(text);
		});
		socket.addEventListener("close", lose);
		socket.addEventListener("error", lose);
		socket.addEventListener("message", ({ data }) => {
			listen();
			let message: unknown;
			try {
				message = JSON.parse(String(data));
			} catch {
				return;
			}
			if (!isObject(message)) return;
			if (typeof message.id === "string") {
				const follower = followers.get(message.id);
				if (typeof message.live === "string") {
					// It ended before the server answered.
					if (!follower) return send({ unfollow: message.live });
					follower.key = message.live;
					byKey.set(message.live, follower);
					follower.request.ready();
				} else if (message.problem !== undefined) {
					follower?.settle(problemFrom(message.problem, undefined));
				}
				return;
			}
			if (typeof message.live !== "string") return;
			const follower = byKey.get(message.live);
			if (message.end === undefined) follower?.request.changed();
			else follower?.settle();
		});
		const connection = {
			follow: (request: LiveLinkRequest) =>
				new Promise<Problem | undefined>((resolve, reject) => {
					const id = `live-${++ids}`;
					const leave = () => {
						const key = followers.get(id)?.key;
						if (key !== undefined) send({ unfollow: key });
						settle();
					};
					const settle = (problem?: Problem) => {
						request.signal.removeEventListener("abort", leave);
						forget(id);
						resolve(problem);
					};
					const fail = () => {
						request.signal.removeEventListener("abort", leave);
						forget(id);
						reject(new Error("The socket was not opened."));
					};
					followers.set(id, { request, settle, fail });
					request.signal.addEventListener("abort", leave);
					send({ id, live: request.contract, input: request.input });
				}),
		};
		return connection;
	};
	let current: ReturnType<typeof open> | undefined;
	return Object.freeze({
		async follow(request: LiveLinkRequest) {
			current ??= open();
			return current.follow(request);
		},
		...(retryMs === undefined ? {} : { retryMs }),
	});
}
