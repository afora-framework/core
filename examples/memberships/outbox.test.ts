import { describe, expect, test } from "bun:test";
import { type Json, worldOf } from "./harness.ts";

const DAY = 86_400_000;

const names = (pushed: Json[]) => pushed.map((frame) => frame.event.name);

describe("outbox and live update", () => {
	test("the reader's session is told (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription, event } = await world.subscriber();
		const pushed = await world.follow(reader.id);
		const other = await world.follow((await world.reader("bia")).id);
		await world.deliver(event);
		await world.drain();
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", subscription.id),
		);
		await world.drain();
		// Ended by the grace job, through `Billing` and not `Lifecycle`.
		world.advance(8 * DAY);
		await world.drain();
		expect(names(pushed)).toEqual(["activated", "graceStarted", "ended"]);
		expect(pushed.map((frame) => frame.topic)).toEqual(
			Array(3).fill(`memberships/${reader.id}`),
		);
		expect(pushed.map((frame) => frame.event.entity.status)).toEqual([
			"active",
			"grace",
			"ended",
		]);
		expect(JSON.stringify(pushed)).not.toContain(subscription.id);
		expect(other).toEqual([]);
	});

	test("a rolled-back call publishes nothing and keeps nothing (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription } = await world.member();
		const pushed = await world.follow(reader.id);
		const before = await world.membershipOf(reader.id);
		const unpaid = {
			membershipId: reader.id,
			subscriptionId: subscription.id,
			status: "past_due" as const,
			revision: before.revision,
		};
		world.failNextCommit();
		await expect(
			world.app.commands.Billing.run("record", unpaid),
		).rejects.toThrow();
		expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
		const after = await world.membershipOf(reader.id);
		expect([after.status, after.revision]).toEqual(["active", before.revision]);
		expect(pushed).toEqual([]);
		// The same call, committed, is told.
		await world.app.commands.Billing.run("record", unpaid);
		await world.drain();
		expect(names(pushed)).toEqual(["graceStarted"]);
	});
});
