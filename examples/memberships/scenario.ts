/**
 * One world with every shape the newsletter stores, made through its API,
 * webhook and jobs: what a change of the entities has to carry over.
 */
import { Delivery } from "@afora/core/experimental";
import type { World } from "./invariants.ts";

const DAY = 86_400_000;

/** Fills an empty world, and answers the ids of what it made. */
export async function fill(world: World) {
	const active = await world.member("ana");
	const grace = await world.member("bia");
	const ended = await world.member("cid");
	const unpaid = world.gateway.raise(
		"subscription.payment_failed",
		grace.subscription.id,
	);
	await world.deliver(
		unpaid,
		world.gateway.raise("subscription.cancelled", ended.subscription.id),
	);
	// A checkout opened and not paid.
	const pending = await world.reader("dan");
	await world.fetch("POST", "/memberships/subscribe", {
		token: pending.token,
		body: { planId: active.planId },
	});
	await world.drain();
	// An event the gateway does not show: kept, and not handled.
	const unseen = world.gateway.raise(
		"subscription.started",
		ended.subscription.id,
	);
	world.hide(ended.subscription.id);
	await world.deliver(unseen);
	await world.drain();
	world.hide(undefined);

	const writer = await world.writer("eve");
	const written = async (title: string, sendAt?: number) => {
		const draft = await world.fetch("POST", "/editions", {
			token: writer.token,
			body: { title, body: "Hello, members." },
		});
		const id = draft.body.edition.id as string;
		if (sendAt !== undefined) {
			await world.fetch("POST", `/editions/${id}/schedule`, {
				token: writer.token,
				body: { sendAt: new Date(sendAt).toISOString() },
			});
		}
		return id;
	};
	const sent = await written("Sent", world.now());
	await world.drain();
	// Its job stays pending until its time.
	const scheduled = await written("Scheduled", world.now() + DAY);
	const draft = await written("Draft");

	// A job stored with an input it no longer takes, as a change of the code
	// can leave one: the next drain gives it up.
	await world.stored.Deliveries.create(
		new Delivery({
			kind: "job",
			queue: "default",
			target: "syncMembership",
			status: "pending",
			dueAt: new Date(world.now()).toISOString(),
			attempts: 0,
			payload: {},
		}),
	);
	await world.drain();

	return {
		planId: active.planId,
		writerId: writer.id,
		readers: {
			pending: pending.id,
			active: active.reader.id,
			grace: grace.reader.id,
			ended: ended.reader.id,
		},
		editions: { draft, scheduled, sent },
		/** The event of a `Payment` and that of a `BillingNotice`. */
		events: {
			payment: active.event.id,
			notice: unpaid.id,
			unhandled: unseen.id,
		},
	};
}
