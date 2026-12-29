// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/** The work beta 7 stores: each state of a delivery, idempotency, audit. */
import {
	type declareWork,
	IDEMPOTENCY_KEY,
	WEBHOOK_SECRET,
} from "../../app/work";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

export async function recordWork(
	work: ReturnType<typeof declareWork>,
	sql: boolean,
) {
	const { app, ran, published } = work;
	const jobs = app.jobs as any;
	// Done and dead: enqueued and run.
	await jobs.receipt.enqueue({ note: "done" }, { key: "done" });
	await jobs.broken.enqueue({});
	await app.deliveries.drain();

	const place = app.outputs.Api.operations.find(
		(operation: any) => operation.id === "Shop.place",
	);
	const invoke = () =>
		place.invoke({ item: "tea" }, { idempotencyKey: IDEMPOTENCY_KEY });
	const placed = plain(await invoke());
	if (JSON.stringify(plain(await invoke())) !== JSON.stringify(placed))
		throw new Error("The answer was not replayed.");

	// Pending, and in the outbox one held behind another.
	await jobs.receipt.enqueue({ note: "pending" }, { key: "pending" });
	const orderId = placed.value?.id ?? placed.id;
	if (sql) await (app.commands as any).Shop.run("confirm", { id: orderId });

	const endpoints = app.repositories.Endpoints as any;
	const endpoint = await endpoints.create({
		url: "https://hooks.stored.test/in",
		topics: ["t"],
	});
	endpoint.change.secret(WEBHOOK_SECRET);
	await endpoints.update(endpoint);

	// Running when the process stopped: its lease is still held.
	await jobs.slow.enqueue({});
	work.stuck.forever = true;
	void app.deliveries.drain({ queues: ["slow"] });
	while (!ran.includes("slow")) await Bun.sleep(10);

	const deliveries = await work.deliveries();
	const states = new Set(deliveries.map((row: any) => row.status));
	for (const state of ["pending", "done", "dead", ...(sql ? ["held"] : [])])
		if (!states.has(state)) throw new Error(`No ${state} delivery.`);
	const audit = plain(await (app.repositories.AuditEntries as any).findMany({}));
	if (!deliveries.some((row: any) => row.key?.includes("tick")))
		throw new Error("No tick of the schedule.");
	if (!deliveries.some((row: any) => row.status === "pending" && row.claimedBy))
		throw new Error("No delivery is running.");
	if (audit.length === 0) throw new Error("No audit entry.");
	if (published.length > 0) throw new Error("Published too early.");

	return {
		ran: [...ran],
		deliveries,
		placed,
		orderId,
		audit: audit.sort((a: any, b: any) => a.id.localeCompare(b.id)),
		endpoints: plain(await endpoints.findMany({})),
	};
}
