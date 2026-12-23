import { App } from "./domain";

const app = await App.start();
const api = app.outputs.Api.build();
app.deliveries.start();

Bun.serve({ port: Number(process.env.PORT ?? 3000), fetch: api.fetch });
console.log(
	"Shared documents API on http://localhost:3000, docs at /openapi.json",
);
