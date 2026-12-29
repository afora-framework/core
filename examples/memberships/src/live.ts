import type { Principal } from "@afora/core";
import type { WebSocketEndpoint, WsSocket } from "@afora/ws";
import { hub } from "./realtime.ts";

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
