import { describe, expect, test } from "bun:test";
import type { PaymentEvent } from "@afora/payments";
import type { MemoryGateway } from "@afora/payments/testing";
import { type Json, worldOf } from "./harness.ts";
import { expiryOf, sessionOf, untilExpiry } from "./src/live.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

const DAY = 86_400_000;

/** A gateway that calls `hook` after it answered for a subscription, before the answer is used. */
function watched() {
	const seen: string[] = [];
	let hook: ((id: string, times: number) => Promise<void>) | undefined;
	return {
		around: (gateway: MemoryGateway): MemoryGateway => ({
			...gateway,
			findSubscription: async (id) => {
				const answer = await gateway.findSubscription(id);
				seen.push(id);
				await hook?.(id, seen.filter((one) => one === id).length);
				return answer;
			},
		}),
		asked: (id: string) => seen.filter((one) => one === id).length,
		after: (run: NonNullable<typeof hook>) => {
			hook = run;
		},
	};
}

/** A socket of `principal`, and the reply to each message it sends. */
function socketOf(
	world: World,
	principal: { subject: string; scopes: string[] } | null,
) {
	const replies: Json[] = [];
	const session = sessionOf(
		world.app.outputs.Live.build(),
		{ send: (text) => void replies.push(JSON.parse(text)) },
		principal,
	);
	return async (message: object) => {
		await session.message(JSON.stringify({ id: 1, ...message }));
		return replies.at(-1);
	};
}

describe("subscriptions", () => {
	test("a paid subscription activates the membership (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription } = await world.member();
		const membership = await world.membershipOf(reader.id);
		expect(membership.status).toBe("active");
		expect(membership.subscriptionId).toBe(subscription.id);
		expect(membership.paidThrough).toBe(
			subscription.currentPeriodEnd?.toISOString(),
		);
	});

	test("a failed renewal starts the grace (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription } = await world.member();
		world.advance(30 * DAY);
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", subscription.id),
		);
		await world.drain();
		const membership = await world.membershipOf(reader.id);
		expect(membership.status).toBe("grace");
		expect(membership.graceUntil).toBe(
			new Date(world.now() + 7 * DAY).toISOString(),
		);
	});

	test("an answer older than the last apply is refused and asked again (#344)", async () => {
		const gateway = watched();
		const world = await worldOf({ around: gateway.around });
		const { reader, planId, subscription } = await world.member();
		await world.deliver(
			world.gateway.raise("subscription.cancelled", subscription.id),
		);
		await world.drain();
		// The reader pays again, and the membership changes between what the
		// gateway answered and the record of it.
		const second = await world.checkout(planId, reader.token);
		let changedAt = -1;
		gateway.after(async (id, times) => {
			if (id !== second.id || times !== 2) return;
			const before = await world.membershipOf(reader.id);
			changedAt = before.revision + 1;
			await world.app.repositories.Memberships.patch(reader.id, {
				revision: changedAt,
			});
		});
		await world.deliver(world.gateway.raise("subscription.started", second.id));
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(gateway.asked(second.id)).toBe(3);
		const membership = await world.membershipOf(reader.id);
		expect(membership.status).toBe("active");
		expect(membership.subscriptionId).toBe(second.id);
		expect(membership.revision).toBe(changedAt + 1);
	});

	test("an old subscription's event after a new one is active changes nothing (#344)", async () => {
		const world = await worldOf();
		const { reader, planId, subscription } = await world.member();
		await world.deliver(
			world.gateway.raise("subscription.cancelled", subscription.id),
		);
		await world.drain();
		const second = await world.checkout(planId, reader.token);
		await world.deliver(world.gateway.raise("subscription.started", second.id));
		await world.drain();
		const before = await world.membershipOf(reader.id);
		expect(before.subscriptionId).toBe(second.id);
		const late: PaymentEvent[] = [
			world.gateway.raise("subscription.cancelled", subscription.id),
			world.gateway.raise("subscription.started", subscription.id),
		];
		for (const event of late) {
			await world.deliver(event);
			await world.drain();
			const after = await world.membershipOf(reader.id);
			expect([after.status, after.subscriptionId, after.paidThrough]).toEqual([
				"active",
				second.id,
				before.paidThrough,
			]);
		}
	});

	test("a renewal during grace reactivates through the notice (#344)", async () => {
		const world = await worldOf();
		const { reader, subscription } = await world.member();
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", subscription.id),
		);
		await world.drain();
		// Paid again, for a period that was recorded already.
		const renewed = world.gateway.raise(
			"subscription.started",
			subscription.id,
		);
		await world.deliver(renewed);
		await world.drain();
		expect(
			await world.app.repositories.PaymentLog.findByEventId(renewed.id),
		).toBeUndefined();
		expect(
			(await world.app.repositories.Notices.findByEventId(renewed.id))?.status,
		).toBe("active");
		const membership = await world.membershipOf(reader.id);
		expect(membership.status).toBe("active");
		expect(membership.graceUntil).toBeUndefined();
	});

	test("a cancellation between payment and apply ends the membership (#344)", async () => {
		const gateway = watched();
		const world = await worldOf({ around: gateway.around });
		const { reader, subscription, event } = await world.subscriber();
		gateway.after(async (id, times) => {
			if (times !== 2) return;
			await world.deliver(world.gateway.raise("subscription.cancelled", id));
		});
		await world.deliver(event);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(
			(await world.app.repositories.PaymentLog.findByEventId(event.id))?.status,
		).toBe("active");
		expect(gateway.asked(subscription.id)).toBeGreaterThan(2);
		expect((await world.membershipOf(reader.id)).status).toBe("ended");
	});

	test("a reader cannot follow another's topic (#344)", async () => {
		const world = await worldOf();
		const { reader } = await world.member();
		const bia = await world.reader("bia");
		const send = socketOf(world, { subject: bia.id, scopes: [] });
		const other = await send({ subscribe: `memberships/${reader.id}` });
		expect(other.problem.status).toBe(403);
		const own = await send({ subscribe: `memberships/${bia.id}` });
		expect(own.subscribed).toBe(`memberships/${bia.id}`);
		// The operations served there act for the caller too.
		const mine = await send({ op: "Reading.mine" });
		expect(mine.problem.status).toBe(404);
	});

	test("a session with no one follows none (#344)", async () => {
		const world = await worldOf();
		const { reader } = await world.member();
		const send = socketOf(world, null);
		const followed = await send({ subscribe: `memberships/${reader.id}` });
		expect(followed.problem.status).toBe(403);
		const mine = await send({ op: "Reading.mine" });
		expect(mine.problem.status).toBe(401);
	});

	test("a socket is closed when its token expires (#344)", () => {
		const exp = 1_800_000_000;
		const token = `a.${btoa(JSON.stringify({ exp }))}.b`;
		expect(expiryOf(token)).toBe(exp * 1000);
		let wait = -1;
		let run = () => {};
		const closed: number[] = [];
		untilExpiry(
			{ close: (code: number) => void closed.push(code) },
			expiryOf(token),
			{
				now: exp * 1000 - 60_000,
				schedule: (due, after) => {
					run = due;
					wait = after;
					return setTimeout(() => {}, 0);
				},
			},
		);
		expect([wait, closed]).toEqual([60_000, []]);
		run();
		expect(closed).toEqual([4001]);
	});
});
