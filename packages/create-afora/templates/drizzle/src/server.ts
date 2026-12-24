import { App, api } from "./api.ts";
import { shutdownOn } from "./shutdown.ts";

export { api };

if (import.meta.main) {
	const server = Bun.serve({ fetch: api.fetch });
	shutdownOn(
		() => server.stop(),
		() => App.stop(),
	);
	console.log(`Serving ${server.url}openapi.json`);
}
