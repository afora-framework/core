import { bunServer, onStopSignal } from "./shutdown.ts";

// Listened for before the application starts, so that a signal is not lost.
const serving = import.meta.main ? onStopSignal() : undefined;
const { App, api } = await import("./api.ts");

export { api };

if (serving) {
	const server = Bun.serve({ fetch: api.fetch });
	serving(bunServer(server), () => App.stop());
	console.log(`Serving ${server.url}openapi.json`);
}
