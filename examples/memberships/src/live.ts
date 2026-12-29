import type { Principal } from "@afora/core";
import type { WebSocketEndpoint, WsSocket } from "@afora/ws";
import { hub } from "./realtime.ts";

/**
 * When a token expires, in milliseconds. Only for a token that was verified:
 * the principal it gives does not carry `exp`.
 */
export const expiryOf = (token: string): number => {
	const payload = atob(
		(token.split(".")[1] as string).replace(/-/g, "+").replace(/_/g, "/"),
	);
	return (JSON.parse(payload) as { exp: number }).exp * 1000;
};

/**
 * Closes the socket when its token expires, so that it cannot go on as someone
 * the API would refuse by then. Answers what cancels it, for a socket that
 * closes first.
 */
export const untilExpiry = (
	socket: { close(code: number, reason: string): void },
	expiry: number,
	{
		now = Date.now(),
		schedule = (run: () => void, after: number) => setTimeout(run, after),
	} = {},
) => {
	const timer = schedule(
		() => socket.close(4001, "Token expired."),
		Math.max(0, expiry - now),
	);
	return () => clearTimeout(timer);
};

/**
 * The session of one socket, opened as `principal` (`null` for nobody). Who
 * owns a topic cannot be said in afora.json, so it is said here: a reader
 * follows their own membership and no other. Sessions are opened only here.
 */
export const sessionOf = (
	endpoint: WebSocketEndpoint,
	socket: WsSocket,
	principal: Principal | null,
) =>
	endpoint.session(socket, {
		hub,
		principal,
		authorize: (topic, _values, who) =>
			!!who && topic === `memberships/${who.subject}`,
	});
