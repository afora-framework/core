import { app } from "./app.ts";
import { serve } from "./serve.ts";

const server = serve(app, Number(process.env.PORT ?? 3000));
console.log(`Memberships on ${server.url}, docs at /openapi.json`);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.once(signal, async () => {
		await server.stop();
		await app.stop();
	});
}
