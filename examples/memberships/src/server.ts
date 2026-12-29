import type { Principal } from "@afora/core";
import { jwtOf } from "@afora/core/adapters";
import type { WsSession } from "@afora/ws";
import { app } from "./app.ts";
import { expiryOf, sessionOf, untilExpiry } from "./live.ts";
import "./register.ts";

const api = app.outputs.Api.build();
const live = app.outputs.Live.build();
const jwt = jwtOf({ secret: { env: "JWT_SECRET" } });

const server = Bun.serve<{
	principal: Principal;
	expiry: number;
	session?: WsSession;
	cancel?: () => void;
}>({
	port: Number(process.env.PORT ?? 3000),
	// A webhook is read whole before its signature can be checked, so a body is
	// bounded before that: 100 events are far under this.
	maxRequestBodySize: 1024 * 1024,
	async fetch(request, server) {
		if (new URL(request.url).pathname !== "/ws") return api.fetch(request);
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
			ws.data.session = sessionOf(live, ws, ws.data.principal);
			ws.data.cancel = untilExpiry(ws, ws.data.expiry);
		},
		message(ws, message) {
			void ws.data.session?.message(message);
		},
		close(ws) {
			ws.data.cancel?.();
			ws.data.session?.close();
		},
	},
});
console.log(`Memberships on ${server.url}, docs at /openapi.json`);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.once(signal, async () => {
		await server.stop(true);
		await app.stop();
	});
}
