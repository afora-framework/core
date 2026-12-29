// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/** The work beta 7 stores: each state of a delivery, idempotency, audit. */
import {
	type declareWork,
	HELD_KEY,
	IDEMPOTENCY_KEY,
	WEBHOOK_SECRET,
} from "../../app/work";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

export async function recordWork(
	work: ReturnType<typeof declareWork>,
	sql: boolean,
	/** Of the version that records. */
	experimental: any,
) {
	const { app, ran, published } = work;
	const jobs = app.jobs as any;
	work.stuck.forever = true;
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

	const orderId = placed.value?.id ?? placed.id;
	if (typeof orderId !== "string") throw new Error("No order was placed.");

	// Each actor and action of the audit log: a caller, a script by its name,
	// a delete and a restore.
	await place.invoke(
		{ item: "coffee" },
		{ principal: { subject: "ana", scopes: ["read"] } },
	);
	const orders = app.repositories.Orders as any;
	const named = experimental.auditedAs(orders, "import");
	const imported = await named.create({ item: "rice", status: "placed" });
	await orders.restore(await orders.delete(imported));
	const gone = await orders.create({ item: "salt", status: "placed" });
	await orders.delete(gone);

	const endpoints = app.repositories.Endpoints as any;
	const endpoint = await endpoints.create({
		url: "https://hooks.stored.test/in",
		topics: ["t"],
	});
	endpoint.change.secret(WEBHOOK_SECRET);
	await endpoints.update(endpoint);

	// Events the endpoint did not take: a delivery of its own for each, keyed.
	if (sql) {
		const refused = await orders.create({ item: "milk", status: "placed" });
		work.endpoint.down = true;
		await (app.commands as any).Shop.run("confirm", { id: refused.id });
		await app.deliveries.drain({ queues: ["events"] });
		await app.deliveries.drain({ queues: ["events"] });
	}

	// Pending, and in the outbox one held behind another.
	await jobs.receipt.enqueue({ note: "pending" }, { key: "pending" });
	if (sql) await (app.commands as any).Shop.run("confirm", { id: orderId });

	// Running when the process stopped: its lease is still held.
	await jobs.slow.enqueue({});
	void app.deliveries.drain({ queues: ["slow"] });
	while (!ran.includes("slow")) await Bun.sleep(10);

	// A call that was running when the process stopped holds its key.
	const hold = app.outputs.Api.operations.find(
		(operation: any) => operation.id === "Held.hold",
	);
	void hold.invoke({}, { idempotencyKey: HELD_KEY });
	while (!ran.includes("hold")) await Bun.sleep(10);

	const deliveries = await work.deliveries();
	const states = new Set(deliveries.map((row: any) => row.status));
	for (const state of ["pending", "done", "dead", ...(sql ? ["held"] : [])])
		if (!states.has(state)) throw new Error(`No ${state} delivery.`);
	const audit = plain(await (app.repositories.AuditEntries as any).findMany({}));
	if (!deliveries.some((row: any) => row.key?.includes("tick")))
		throw new Error("No tick of the schedule.");
	if (!deliveries.some((row: any) => row.status === "pending" && row.claimedBy))
		throw new Error("No delivery is running.");
	const kinds = new Set(deliveries.map((row: any) => row.kind));
	if (sql && !kinds.has("subscription"))
		throw new Error("No delivery of a subscription.");
	if (sql && !deliveries.some((row: any) => row.kind === "publish" && row.key))
		throw new Error("No delivery of an endpoint.");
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
