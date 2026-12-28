import { App } from "./domain";

const app = await App.start();
const api = app.outputs.Api.build();

const server = Bun.serve({
	port: Number(process.env.PORT ?? 3000),
	fetch: api.fetch,
});
console.log(`Chat API on ${server.url}, docs at /openapi.json`);
