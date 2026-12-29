/** The routes by hand as a process of its own, for `compare.ts` to measure. */
import { Database } from "bun:sqlite";
import { handApp } from "./hand.ts";

const database = new Database(process.env.MEMBERSHIPS_DB as string);
const app = handApp(database, process.env.JWT_SECRET as string);
const server = Bun.serve({ port: 0, fetch: app.fetch });
process.on("message", (message: { id: number }) => {
	const { user, system } = process.cpuUsage();
	process.send?.({ id: message.id, result: user + system });
});
process.send?.({ url: server.url.href });
