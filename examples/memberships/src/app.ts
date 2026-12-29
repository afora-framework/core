import { App } from "./domain";

/** The started application, with its jobs, events and schedules running. */
export const app = await App.start();
// Creates the tables of a database that needs them; memory needs none.
await app.migrate({ mode: "apply" });
app.deliveries.start();
