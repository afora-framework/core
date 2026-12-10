import { App } from "./domain";

await App.start();

/** The output Api of afora.json: an HTTP API on Hono, with its OpenAPI document. */
export const api = App.outputs.Api.build();

if (import.meta.main) {
	const server = Bun.serve({ fetch: api.fetch });
	console.log(`Serving ${server.url}openapi.json`);
}
