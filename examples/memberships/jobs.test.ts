import { describe, expect, spyOn, test } from "bun:test";
import type { MemoryGateway } from "@afora/payments/testing";
import { worldOf } from "./harness.ts";
import { Membership } from "./src/domain";

type World = Awaited<ReturnType<typeof worldOf>>;

const DAY = 86_400_000;

/** A member whose renewal was not paid, so in grace from now. */
async function lapsing(world: World, name?: string) {
	const paid = await world.member(name);
	await world.deliver(
		world.gateway.raise("subscription.payment_failed", paid.subscription.id),
	);
	await world.drain();
	return paid;
}

const statusOf = async (world: World, id: string) =>
	(await world.membershipOf(id)).status;

describe("jobs and grace", () => {
	test("the grace ends after seven days and not before (#344)", async () => {
		let asked = 0;
		const world = await worldOf({
			around: (gateway: MemoryGateway): MemoryGateway => ({
				...gateway,
				findSubscription: (id) => {
					asked += 1;
					return gateway.findSubscription(id);
				},
			}),
		});
		const { reader } = await lapsing(world);
		const before = asked;
		world.advance(7 * DAY - 1);
		await world.drain();
		expect(await statusOf(world, reader.id)).toBe("grace");
		expect(asked).toBe(before);
		world.advance(60_000);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(await statusOf(world, reader.id)).toBe("ended");
	});

	test("a payment confirmed while the job runs keeps the member (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription } = await lapsing(world);
		// The gateway collected, and its webhook has not arrived.
		world.gateway.raise("subscription.started", subscription.id);
		world.advance(8 * DAY);
		await world.drain();
		const membership = await world.membershipOf(reader.id);
		expect(membership.status).toBe("active");
		expect(membership.graceUntil).toBeUndefined();
	});

	test("the job twice ends it once (#344)", async () => {
		const world = await worldOf();
		const { reader } = await lapsing(world);
		let ends = 0;
		const hear = Membership.prototype.hear;
		const spy = spyOn(Membership.prototype, "hear").mockImplementation(
			function (this: Membership, answer, now) {
				const before = this.status;
				const heard = hear.call(this, answer, now);
				if (before !== "ended" && this.status === "ended") ends += 1;
				return heard;
			},
		);
		try {
			world.advance(8 * DAY);
			await world.app.schedules.closeLapsed.run();
			await world.app.schedules.closeLapsed.run();
			const report = await world.drain();
			expect([report.failed, report.dead]).toEqual([0, 0]);
		} finally {
			spy.mockRestore();
		}
		expect(await statusOf(world, reader.id)).toBe("ended");
		expect(ends).toBe(1);
	});

	test("a subscription the gateway does not know ends after the grace and stops no other (#344)", async () => {
		const world = await worldOf();
		const unknown = await lapsing(world, "ana");
		const other = await lapsing(world, "bia");
		// As after a restart of the memory gateway, which forgets what it held.
		await world.app.repositories.Memberships.patch(unknown.reader.id, {
			subscriptionId: "sub_forgotten",
		});
		await world.drain();
		expect(await statusOf(world, unknown.reader.id)).toBe("grace");
		world.advance(8 * DAY);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(await statusOf(world, unknown.reader.id)).toBe("ended");
		expect(await statusOf(world, other.reader.id)).toBe("ended");
	});

	test("every lapsed membership is queued, past one page (#344)", async () => {
		const world = await worldOf();
		const graceUntil = new Date(world.now() - 1).toISOString();
		for (let index = 0; index < 501; index += 1) {
			await world.app.repositories.Memberships.create(
				new Membership({
					id: `reader-${index}`,
					planId: "plan",
					status: "grace",
					subscriptionId: `sub_${index}`,
					graceUntil,
					revision: 0,
				}),
			);
		}
		world.advance(60_000);
		await world.drain();
		const { total } = await world.app.repositories.Memberships.findPage({
			where: { status: "ended" },
			limit: 1,
		});
		expect(total).toBe(501);
	});
});
