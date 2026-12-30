// Mounted into the container by scripts/e2e.ts: no route makes a writer.
import { App } from "../src/domain";
import { addWriter } from "../src/seed.ts";

const app = await App.start();
await addWriter(app, JSON.parse(process.env.WRITER as string));
await app.stop();
