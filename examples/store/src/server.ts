import { App } from "./domain";

const app = await App.start();
const api = app.outputs.Api.build();
// Cancels the orders nobody paid in time.
app.deliveries.start();

const server = Bun.serve({
	port: Number(process.env.PORT ?? 3000),
	fetch: api.fetch,
});
console.log(`Store API on ${server.url}, docs at /openapi.json`);
