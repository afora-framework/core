import { describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	inMemoryProvider,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import {
	NotificationChannels,
	notificationOf,
	notifierOf,
	Recipients,
} from "../src/index";
import { memoryNotifications } from "../src/testing";

// The example of docs/notifications.md.
const OrderShipped = notificationOf({
	name: "orderShipped",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
	channels: {
		mail: {
			subject: "Your order {{orderId}} left",
			text: ({ orderId }) => `Order ${orderId} is on its way.`,
		},
		sms: { text: "Order {{orderId}} left" },
	},
});

const notifier = notifierOf(OrderShipped);

class ShipOrder extends useCaseOf({
	name: "ShipOrder",
	blueprint: blueprintOf((ctx) => ({
		orderId: ctx.string,
		buyer: ctx.string,
	})),
	response: blueprintOf((ctx) => ({
		queued: ctx.integer,
		skipped: ctx.integer,
	})),
	dependencies: { notify: notifier.Send },
}) {
	execute({ notify } = this.dependencies) {
		const { orderId, buyer } = this.input;
		return notify({ to: buyer, data: { orderId } });
	}
}

const sent = memoryNotifications();
const Deliveries = deliveriesOf();
const App = applicationOf({
	name: "shop",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { ...notifier.useCases, ShipOrder },
	delivery: { repository: Deliveries },
	jobs: notifier.jobs(),
	services: {
		[NotificationChannels.name]: () => ({ mail: sent.mail, sms: sent.sms }),
		[Recipients.name]: () => ({
			// No address: the channel is skipped.
			addressOf: (subject: string, channel: string) =>
				channel === "mail" ? `${subject}@example.com` : undefined,
		}),
	},
});

describe("the example of the docs", () => {
	it("sends by the channels the receiver has an address for (#372)", async () => {
		const Ship = App.useCases.ShipOrder;
		const done = await new Ship({ orderId: "42", buyer: "ana" }).execute();
		expect(done).toEqual({ queued: 1, skipped: 1 });
		await App.deliveries.drain();
		expect(sent.mail.sent.map(({ content }) => content.subject)).toEqual([
			"Your order 42 left",
		]);
		expect(sent.sms.sent).toEqual([]);
	});
});
