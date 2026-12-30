import type { ILogger, Principal } from "@afora/core";
import { jwtOf } from "@afora/core/adapters";
import type { WsSession } from "@afora/ws";
import type { App } from "./domain";
import { expiryOf, sessionOf, untilExpiry } from "./live.ts";
import "./register.ts";

/** What is served of a started application: its two outputs. */
export interface Served {
	/** Told of a webhook that was refused: no use case runs for it. */
	readonly logger?: Pick<ILogger, "warn">;
	readonly outputs: {
		readonly Api: {
			build(): { fetch(request: Request): Response | Promise<Response> };
		};
		readonly ProbeApi: {
			build(): { fetch(request: Request): Response | Promise<Response> };
		};
		readonly Live: (typeof App)["outputs"]["Live"];
	};
}

/**
 * Serves the API and the socket of a started application on `port` (0 takes a
 * free one). It is what `server.ts` runs, and what the load run measures.
 */
export function serve(app: Served, port: number) {
	const api = app.outputs.Api.build();
	const probes = app.outputs.ProbeApi.build();
	const live = app.outputs.Live.build();
	const sockets = new Set<{ close(code: number, reason: string): void }>();
	const jwt = jwtOf({ secret: { env: "JWT_SECRET" } });

	const server = Bun.serve<{
		principal: Principal;
		expiry: number;
		session?: WsSession;
		cancel?: () => void;
	}>({
		port,
		// A webhook is read whole before its signature can be checked, so a body
		// is bounded before that: 100 events are far under this.
		maxRequestBodySize: 1024 * 1024,
		async fetch(request, server) {
			const { pathname } = new URL(request.url);
			if (pathname === "/health" || pathname === "/ready") {
				return probes.fetch(request);
			}
			if (pathname === "/api/billing/webhook") {
				const response = await api.fetch(request);
				if (response.status >= 400) {
					app.logger?.warn("webhook-refused", { status: response.status });
				}
				return response;
			}
			if (pathname !== "/ws") return api.fetch(request);
			// The socket is whoever the token of the upgrade says, and no one else.
			const sent = request.headers.get("authorization") ?? "";
			const token = sent.replace(/^Bearer +/i, "");
			const principal = await jwt.verify(token).catch(() => null);
			if (!principal) return new Response("Unauthorized", { status: 401 });
			const data = { principal, expiry: expiryOf(token) };
			if (server.upgrade(request, { data })) return undefined;
			return new Response("Upgrade required", { status: 426 });
		},
		websocket: {
			open(ws) {
				sockets.add(ws);
				ws.data.session = sessionOf(live, ws, ws.data.principal);
				ws.data.cancel = untilExpiry(ws, ws.data.expiry);
			},
			message(ws, message) {
				void ws.data.session?.message(message);
			},
			close(ws) {
				sockets.delete(ws);
				ws.data.cancel?.();
				ws.data.session?.close();
			},
		},
	});
	return {
		url: server.url,
		/** Closes the port and the sockets; the application is stopped apart. */
		stop: () => server.stop(true),
		/** Takes no more requests; resolves once the open ones were answered. */
		close: () => {
			for (const ws of sockets) ws.close(1001, "Server stopping");
			return server.stop();
		},
	};
}
