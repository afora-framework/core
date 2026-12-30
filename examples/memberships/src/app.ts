import { App } from "./domain";

/** The started application, with its jobs, events and schedules running. */
export const app = await App.start();
// Creates the tables of a database that needs them; memory needs none.
await app.migrate({ mode: "apply" });
// A candidate of scripts/deploy.ts, started beside the version that serves,
// answers /ready and runs no job.
if (!process.env.PREFLIGHT) app.deliveries.start();
