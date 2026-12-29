import { describe, expect, test } from "bun:test";
import type { MemoryGateway } from "@afora/payments/testing";
import { type Json, worldOf } from "./harness.ts";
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

/** The stored `syncMembership` jobs, by the membership each is about. */
async function syncJobs(world: World) {
	const rows = [];
	for (const status of ["pending", "done", "dead"] as const) {
		rows.push(
			...(await world.app.repositories.Deliveries.findMany({
				where: { queue: "default", status },
			})),
		);
	}
	return rows
		.filter((row) => row.target === "syncMembership")
		.map((row) => ({ of: (row.payload as Json).membershipId as string }));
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
		const pushed = await world.follow(reader.id);
		world.advance(8 * DAY);
		await world.app.schedules.closeLapsed.run();
		await world.app.schedules.closeLapsed.run();
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(await statusOf(world, reader.id)).toBe("ended");
		expect(pushed.map((frame) => frame.event.name)).toEqual(["ended"]);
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

	test("the jobs do not pile up while the gateway is down, and a dead one is replaced (#344)", async () => {
		let down = false;
		const world = await worldOf({
			around: (gateway: MemoryGateway): MemoryGateway => ({
				...gateway,
				findSubscription: (id) => {
					if (down) return Promise.reject(new Error("The gateway is down."));
					return gateway.findSubscription(id);
				},
			}),
		});
		const lapsed = [
			(await lapsing(world, "ana")).reader.id,
			(await lapsing(world, "bia")).reader.id,
		];
		down = true;
		world.advance(8 * DAY);
		let died = 0;
		// Four hours of ticks: longer than the ten attempts of a job take.
		for (let tick = 0; tick < 240; tick += 1) {
			died += (await world.drain()).dead;
			const jobs = await syncJobs(world);
			for (const id of lapsed) {
				expect(jobs.filter((job) => job.of === id).length).toBe(1);
			}
			expect(jobs.length).toBe(2);
			world.advance(60_000);
		}
		expect(died).toBeGreaterThanOrEqual(2);
		down = false;
		// What waits out its backoff runs within an hour; what had died is new.
		for (let tick = 0; tick < 61; tick += 1) {
			await world.drain();
			world.advance(60_000);
		}
		for (const id of lapsed) expect(await statusOf(world, id)).toBe("ended");
	});

	test("a job that ended without closing does not hold back the next one (#344)", async () => {
		let another = false;
		const world = await worldOf({
			around: (gateway: MemoryGateway): MemoryGateway => ({
				...gateway,
				findSubscription: async (id) => {
					const found = await gateway.findSubscription(id);
					return another ? { ...found, reference: "another" } : found;
				},
			}),
		});
		const { reader } = await lapsing(world);
		// The job is done, with nothing to apply: the membership stays in grace.
		another = true;
		world.advance(8 * DAY);
		await world.drain();
		expect(await statusOf(world, reader.id)).toBe("grace");
		another = false;
		world.advance(60_000);
		await world.drain();
		expect(await statusOf(world, reader.id)).toBe("ended");
	});
});
