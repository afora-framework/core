/**
 * What the newsletter holds when things go wrong: a checkout other than the
 * one last chosen is paid, the gateway is down for days, jobs die, an event is
 * lost. In memory and on SQLite.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { type Json, worldOf } from "./harness.ts";
import { databaseOf } from "./src/database.ts";
import { ActivateMembership } from "./src/handlers/reconcile.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

const HOUR = 3_600_000;
const DAY = 86_400_000;

async function settle(world: World) {
	const report = await world.drain();
	expect([report.failed, report.dead]).toEqual([0, 0]);
}

/** Runs what is queued for `hours`, an hour at a time, failures and all. */
async function pass(world: World, hours: number) {
	for (let hour = 0; hour < hours; hour += 1) {
		await world.drain();
		world.advance(HOUR);
	}
	await world.drain();
}

const activations = (frames: Json[]) =>
	frames.filter((frame) => frame.event?.name === "activated").length;

const paymentsOf = async (world: World, eventId: string) =>
	[
		await world.stored.PaymentLog.findByEventId(eventId),
		await world.stored.Notices.findByEventId(eventId),
	].filter((record) => record !== undefined).length;

for (const [where, url] of [
	["in memory", undefined],
	["on SQLite", ":memory:"],
] as const) {
	const open = () => worldOf({ store: databaseOf(url) });

	/** A writer's two plans, and a reader who opens both checkouts. */
	async function twoPlans(world: World) {
		const { token } = await world.writer("owner");
		const add = async (gatewayPlanId: string, price: number) => {
			const added = await world.fetch("POST", "/plans", {
				token,
				body: { name: gatewayPlanId, price, gatewayPlanId },
			});
			return added.body.plan.id as string;
		};
		return { writer: token, add };
	}

	const checkoutOf = async (world: World, token: string, planId: string) => {
		const opened = await world.fetch("POST", "/memberships/subscribe", {
			token,
			body: { planId },
		});
		return opened.body.redirectUrl.split("/").at(-1) as string;
	};

	describe(`recovery ${where}`, () => {
		test(`a reader who pays the cheap plan after choosing the dear one is on the cheap one ${where} (#344)`, async () => {
			const world = await open();
			const { add } = await twoPlans(world);
			const cheap = await add("plan_cheap", 100);
			const dear = await add("plan_dear", 99_900);
			const eve = await world.reader("eve");
			const first = await checkoutOf(world, eve.token, cheap);
			await checkoutOf(world, eve.token, dear);
			const paid = world.gateway.completeCheckout(first);
			await world.deliver(world.gateway.raise("subscription.started", paid.id));
			await settle(world);
			const membership = await world.membershipOf(eve.id);
			expect([membership.status, membership.planId]).toEqual(["active", cheap]);
		});

		test(`a plan the catalog does not have activates nothing, until it is added ${where} (#344)`, async () => {
			const world = await open();
			const ana = await world.subscriber();
			const other = world.gateway.completeCheckout(
				(
					await world.gateway.subscriptionCheckout({
						plan: "plan_yearly",
						reference: ana.reader.id,
						returnUrl: "https://memberships.example/thanks",
					})
				).redirectUrl
					.split("/")
					.at(-1) as string,
			);
			const event = world.gateway.raise("subscription.started", other.id);
			await world.deliver(event);
			await settle(world);
			expect((await world.membershipOf(ana.reader.id)).status).toBe("pending");
			expect((await world.stored.Notices.findByEventId(event.id))?.plan).toBe(
				"plan_yearly",
			);
			const { add } = await twoPlans(world);
			const yearly = await add("plan_yearly", 19_000);
			await pass(world, 2);
			const membership = await world.membershipOf(ana.reader.id);
			expect([membership.status, membership.planId]).toEqual([
				"active",
				yearly,
			]);
		});

		test(`a paid member becomes active once after the gateway was down for days ${where} (#344)`, async () => {
			const world = await open();
			const { reader, event } = await world.subscriber();
			const pushed = await world.follow(reader.id);
			world.outage(true);
			expect((await world.deliver(event)).status).toBe(200);
			await pass(world, 72);
			expect((await world.membershipOf(reader.id)).status).toBe("pending");
			world.outage(false);
			await pass(world, 2);
			expect((await world.membershipOf(reader.id)).status).toBe("active");
			await pass(world, 48);
			expect(activations(pushed)).toBe(1);
			expect(await paymentsOf(world, event.id)).toBe(1);
		});

		test(`a paid member becomes active once when the activation dies after the record ${where} (#344)`, async () => {
			const world = await open();
			const { reader, event } = await world.subscriber();
			const pushed = await world.follow(reader.id);
			const broken = spyOn(
				ActivateMembership.prototype,
				"execute",
			).mockImplementation(() => Promise.reject(new Error("A blip.")));
			try {
				await world.deliver(event);
				await world.drain();
				expect(await paymentsOf(world, event.id)).toBe(1);
				expect((await world.membershipOf(reader.id)).status).toBe("pending");
				// The activation spends every attempt and dies.
				await pass(world, 12);
			} finally {
				broken.mockRestore();
			}
			await pass(world, 2);
			expect((await world.membershipOf(reader.id)).status).toBe("active");
			await pass(world, 48);
			expect(activations(pushed)).toBe(1);
			expect(await paymentsOf(world, event.id)).toBe(1);
		});

		test(`an event of a subscription the gateway does not show yet is asked about again ${where} (#344)`, async () => {
			const world = await open();
			const { reader, event, subscription } = await world.subscriber();
			world.hide(subscription.id);
			await world.deliver(event);
			await settle(world);
			expect((await world.membershipOf(reader.id)).status).toBe("pending");
			world.hide(undefined);
			await pass(world, 2);
			expect((await world.membershipOf(reader.id)).status).toBe("active");
		});

		test(`an event not handled yet is queued again when sent again, one job at a time ${where} (#344)`, async () => {
			const world = await open();
			const { event } = await world.subscriber();
			world.outage(true);
			for (let sent = 0; sent < 2; sent += 1) {
				expect((await world.deliver(event)).body).toEqual({
					outcomes: ["queued"],
				});
			}
			const waiting = await world.stored.Deliveries.findMany({
				where: { queue: "default", status: "pending" },
			});
			expect(waiting.filter((row) => row.target === "readEvent")).toHaveLength(
				1,
			);
			world.outage(false);
			await pass(world, 2);
			expect((await world.deliver(event)).body).toEqual({
				outcomes: ["recorded"],
			});
		});

		test(`a cancellation whose event was lost is found after the period ends ${where} (#344)`, async () => {
			const world = await open();
			const ana = await world.member("ana");
			const bia = await world.member("bia");
			// Cancelled at the gateway, and no webhook arrives.
			world.gateway.raise("subscription.cancelled", ana.subscription.id);
			world.advance(30 * DAY);
			await settle(world);
			expect((await world.membershipOf(ana.reader.id)).status).toBe("active");
			world.advance(2 * DAY);
			await settle(world);
			expect((await world.membershipOf(ana.reader.id)).status).toBe("ended");
			expect((await world.membershipOf(bia.reader.id)).status).toBe("active");
		});

		test(`a member who still pays is asked about once a day after the period ${where} (#344)`, async () => {
			const world = await open();
			const { reader } = await world.member();
			world.advance(32 * DAY);
			await settle(world);
			const asked = (await world.membershipOf(reader.id)).revision;
			for (let tick = 0; tick < 5; tick += 1) {
				world.advance(60_000);
				await settle(world);
			}
			const after = await world.membershipOf(reader.id);
			expect([after.status, after.revision]).toEqual(["active", asked]);
		});
	});

	/** A member whose renewal was not paid, so in grace. */
	async function unpaid(world: World) {
		const paid = await world.member();
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", paid.subscription.id),
		);
		await settle(world);
		expect((await world.membershipOf(paid.reader.id)).status).toBe("grace");
		return paid;
	}

	describe(`an answer about someone who paid ${where}`, () => {
		test(`active with a plan the catalog lacks keeps a lapsed grace, asked again a day later ${where} (#344)`, async () => {
			const world = await open();
			const { reader, subscription } = await unpaid(world);
			world.says(subscription.id, { status: "active", plan: "plan_retired" });
			world.advance(8 * DAY);
			await settle(world);
			const kept = await world.membershipOf(reader.id);
			expect([kept.status, kept.graceUntil]).toEqual([
				"grace",
				new Date(world.now() + DAY).toISOString(),
			]);
			for (let tick = 0; tick < 5; tick += 1) {
				world.advance(60_000);
				await settle(world);
			}
			expect((await world.membershipOf(reader.id)).revision).toBe(
				kept.revision,
			);
			world.advance(DAY);
			await settle(world);
			const again = await world.membershipOf(reader.id);
			expect([again.status, again.revision]).toEqual([
				"grace",
				kept.revision + 1,
			]);
			// Once the gateway no longer says it is paid, the grace is over.
			world.says(subscription.id, { status: "past_due" });
			world.advance(2 * DAY);
			await settle(world);
			expect((await world.membershipOf(reader.id)).status).toBe("ended");
		});

		test(`a member moved to a plan the catalog lacks keeps the plan and moves paidThrough ${where} (#344)`, async () => {
			const world = await open();
			const { reader, planId, subscription } = await world.member();
			const later = new Date(world.now() + 60 * DAY);
			world.says(subscription.id, {
				plan: "plan_retired",
				currentPeriodEnd: later,
			});
			await world.deliver(
				world.gateway.raise("subscription.started", subscription.id),
			);
			await settle(world);
			const membership = await world.membershipOf(reader.id);
			expect([
				membership.status,
				membership.planId,
				membership.paidThrough,
			]).toEqual(["active", planId, later.toISOString()]);
		});

		test(`a cancellation is found for a member with no known end of period ${where} (#344)`, async () => {
			const world = await open();
			const { reader, subscription, event } = await world.subscriber();
			world.says(subscription.id, { currentPeriodEnd: undefined });
			await world.deliver(event);
			await settle(world);
			expect((await world.membershipOf(reader.id)).status).toBe("active");
			// Cancelled at the gateway, and no webhook arrives.
			world.gateway.raise("subscription.cancelled", subscription.id);
			world.advance(2 * DAY);
			await settle(world);
			expect((await world.membershipOf(reader.id)).status).toBe("ended");
		});

		test(`an outage at the end of the grace ends nothing ${where} (#344)`, async () => {
			const world = await open();
			const { reader } = await unpaid(world);
			world.outage(true);
			world.advance(8 * DAY);
			await pass(world, 3);
			expect((await world.membershipOf(reader.id)).status).toBe("grace");
		});
	});

	test(`an id with a control character is skipped and the rest of the request is kept ${where} (#344)`, async () => {
		const world = await open();
		const { reader, event, subscription } = await world.subscriber();
		const answer = await world.webhook(
			await world.gateway.webhookOf([
				{ id: "evt\u0000x", subscriptionId: subscription.id },
				{ id: "evt_nul", subscriptionId: "sub\u0000x" },
				event,
			] as never),
		);
		expect([answer.status, answer.body.outcomes]).toEqual([
			200,
			["skipped", "skipped", "queued"],
		]);
		await settle(world);
		expect((await world.membershipOf(reader.id)).status).toBe("active");
	});
}
