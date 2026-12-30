import { tellCrashes } from "./crash.ts";
import { serve } from "./serve.ts";
import { onStopSignal } from "./shutdown.ts";
import { status } from "./status.ts";

// From before the application starts, so that no signal is lost.
let gaveUp = () => {};
const onStop = onStopSignal(undefined, () => gaveUp());
const { app } = await import("./app.ts");
tellCrashes(app.logger);
// What still runs keeps its lease for five minutes before it is run again.
gaveUp = () => app.logger.error("stop-timeout");
if (process.env.STATUS_FILE) {
	status.start(process.env.STATUS_FILE, process.env.APP_VERSION ?? "dev");
}
const server = serve(app, Number(process.env.PORT ?? 3000));
onStop({ close: server.close, force: server.stop }, async () => {
	await app.stop();
	status.stop();
});
console.log(`Memberships on ${server.url}, docs at /openapi.json`);
