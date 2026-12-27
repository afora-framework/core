import { App } from "./domain";

await App.start();

/** The HTTP API of afora.json: the output Api, with GET /health and GET /ready of the output ProbeApi. */
export const api = App.outputs.Api.build().route(
	"/",
	App.outputs.ProbeApi.build(),
);

export { App };
