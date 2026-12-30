import { serve } from "./serve.ts";
import { onStopSignal } from "./shutdown.ts";
import { status } from "./status.ts";

// From before the application starts, so that no signal is lost.
const onStop = onStopSignal();
const { app } = await import("./app.ts");
if (process.env.STATUS_FILE) {
	status.start(process.env.STATUS_FILE, process.env.APP_VERSION ?? "dev");
}
const server = serve(app, Number(process.env.PORT ?? 3000));
onStop({ close: server.close, force: server.stop }, async () => {
	await app.stop();
	status.stop();
});
console.log(`Memberships on ${server.url}, docs at /openapi.json`);
