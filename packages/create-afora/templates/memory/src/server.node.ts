/** The server on Node, as Dockerfile.node builds it; server.ts is the one on Bun. */
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { nodeServer, onStopSignal } from "./shutdown.ts";

// Listened for before the application starts, so that a signal is not lost.
const serving = onStopSignal();
const { App, api } = await import("./api.ts");

const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: api.fetch, port }, () => {
	console.log(`Serving on port ${port}`);
});
serving(nodeServer(server as Server), () => App.stop());
