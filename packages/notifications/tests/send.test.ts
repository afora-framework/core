import { describe, expect, it } from "bun:test";
import { blueprintOf, inMemoryProvider } from "@afora/core";
import { DeliveryRejected } from "@afora/core/experimental";
import { notificationOf } from "../src/index";
import { shopOf } from "./send.fixtures";

const sentOf = (shop: ReturnType<typeof shopOf>) =>
	(["mail", "sms", "push"] as const).map(
		(name) => shop.memory[name].sent.length,
	);

describe("sending by the outbox", () => {
	it("stores one delivery for each person and channel, and each gets it once (#372)", async () => {
		const shop = shopOf();
		expect(await shop.ship(["ana", "bia", "ana"])).toEqual({
			queued: 6,
			skipped: 0,
		});
		expect(await shop.rows()).toHaveLength(6);
		expect(sentOf(shop)).toEqual([0, 0, 0]);
		await shop.drain();
		await shop.drain();
		expect(sentOf(shop)).toEqual([2, 2, 2]);
		expect(shop.memory.mail.sent[0]).toMatchObject({
			notification: "orderShipped",
			address: expect.stringContaining("@x.test"),
			content: { subject: "Order 42", text: "It left." },
		});
	});

	it("skips and counts a channel with no address (#372)", async () => {
		const shop = shopOf();
		shop.unknown.add("sms:ana");
		expect(await shop.ship(["ana"])).toEqual({ queued: 2, skipped: 1 });
		await shop.drain();
		expect(sentOf(shop)).toEqual([1, 0, 1]);
	});

	it("sends nothing when the transaction rolls back (#372)", async () => {
		const shop = shopOf();
		await expect(shop.ship(["ana"], { fail: true })).rejects.toThrow();
		expect(await shop.rows()).toHaveLength(0);
		await shop.drain();
		expect(sentOf(shop)).toEqual([0, 0, 0]);
	});

	it("tries a channel that fails again, without sending on those that worked (#372)", async () => {
		const shop = shopOf();
		shop.failing.set("sms", new Error("down"));
		await shop.ship(["ana"]);
		await shop.drain();
		expect(sentOf(shop)).toEqual([1, 0, 1]);
		shop.failing.clear();
		shop.clock.advance(60_000);
		await shop.drain();
		expect(sentOf(shop)).toEqual([1, 1, 1]);
		expect(shop.attempts.toSorted()).toEqual([
			"mail:ana",
			"push:ana",
			"sms:ana",
			"sms:ana",
		]);
	});

	it("goes on in another process from where one stopped between two channels (#372)", async () => {
		const provider = inMemoryProvider();
		const first = shopOf({ provider });
		// Its send of the SMS never ends: the process is as good as gone.
		first.hanging.add("sms");
		await first.ship(["ana"]);
		void first.drain();
		await Bun.sleep(20);
		expect(sentOf(first)).toEqual([1, 0, 1]);
		const second = shopOf({ provider });
		second.clock.set(first.clock.now() + 6 * 60_000);
		await second.drain();
		expect(sentOf(second)).toEqual([0, 1, 0]);
	});

	it("stores the same event delivered twice once (#372)", async () => {
		const shop = shopOf();
		await shop.ship(["ana"], { key: "event-1" });
		await shop.drain();
		expect(await shop.ship(["ana"], { key: "event-1" })).toEqual({
			queued: 0,
			skipped: 0,
		});
		await shop.drain();
		expect(sentOf(shop)).toEqual([1, 1, 1]);
		await shop.ship(["ana"], { key: "event-2" });
		await shop.drain();
		expect(sentOf(shop)).toEqual([2, 2, 2]);
	});

	it("gives up at once on what a channel says will never work (#372)", async () => {
		const shop = shopOf();
		shop.failing.set(
			"push",
			new DeliveryRejected({ source: "t", details: { reason: "gone" } }),
		);
		await shop.ship(["ana"]);
		await shop.drain();
		const dead = (await shop.rows()).filter(({ status }) => status === "dead");
		expect(dead).toHaveLength(1);
		expect(dead[0]?.attempts).toBe(1);
	});

	it("is called from a step (#372)", async () => {
		const shop = shopOf();
		expect(await shop.run("steps", { orderId: "7" })).toEqual({
			queued: 3,
			skipped: 0,
		});
	});

	it("delivers nothing when its use case is called and not its job (#372)", async () => {
		const shop = shopOf();
		const Deliver = shop.notifier.useCases.DeliverOrderShipped as never as new (
			input: unknown,
		) => { execute(): Promise<unknown> };
		await expect(
			new Deliver({
				receiver: "ana",
				channel: "mail",
				data: { orderId: "1" },
			}).execute(),
		).rejects.toThrow();
		expect(sentOf(shop)).toEqual([0, 0, 0]);
	});

	it("refuses what cannot be rendered before anything is stored (#372)", async () => {
		const shop = shopOf({
			notification: notificationOf({
				name: "orderShipped",
				blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
				channels: {
					push: { title: "t", body: "b", link: "{{orderId}}" },
				},
			}) as never,
		});
		await expect(shop.ship(["ana"])).rejects.toThrow();
		expect(await shop.rows()).toHaveLength(0);
	});
});
