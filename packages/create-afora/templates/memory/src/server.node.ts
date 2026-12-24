/** The server on Node, as Dockerfile.node builds it; server.ts is the one on Bun. */
import { serve } from "@hono/node-server";
import { App, api } from "./api.ts";
import { shutdownOn } from "./shutdown.ts";

const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: api.fetch, port }, () => {
	console.log(`Serving on port ${port}`);
});
shutdownOn(
	() =>
		new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()));
		}),
	() => App.stop(),
);
