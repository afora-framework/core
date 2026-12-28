import { describe, expect, it } from "bun:test";
import { blueprintOf } from "@afora/core";
import {
	CHANNELS,
	InvalidNotification,
	InvalidNotificationData,
	notificationOf,
} from "../src/index";
import { contentOf, dataOf } from "../src/render";
import { channelContract, memoryNotifications } from "../src/testing";

const Order = blueprintOf((ctx) => ({
	orderId: ctx.string,
	note: ctx.optional.string,
	buyer: blueprintOf((c) => ({ name: c.string })),
}));

const Shipped = notificationOf({
	name: "orderShipped",
	blueprint: Order,
	channels: {
		mail: {
			subject: "Order {{orderId}} for {{ buyer.name }}",
			text: "Hi {{buyer.name}}.{{note}}",
			html: "<p>{{buyer.name}}</p>",
		},
		inApp: {
			title: "Shipped",
			text: ({ orderId }) => `Order ${orderId}`,
			link: "/orders/{{orderId}}",
		},
		push: { title: "Shipped", body: "{{orderId}}" },
		sms: { text: "{{orderId}}" },
	},
});

const input = { orderId: "a/1?", buyer: { name: "<Ana>\r\nBcc: x" } };

describe("notificationOf and the memory channels", () => {
	it("renders every channel, and each records its own (#372)", async () => {
		const memory = memoryNotifications();
		const data = dataOf(Shipped, input);
		for (const channel of Shipped.channels) {
			await memory[channel].send({
				id: "1",
				notification: Shipped.name,
				receiver: "ana",
				address: "ana@example.com",
				content: contentOf(Shipped, channel, data) as never,
			});
		}
		expect(Shipped.channels).toEqual([...CHANNELS]);
		expect(memory.mail.sent.map(({ content }) => content)).toEqual([
			{
				subject: "Order a/1? for <Ana> Bcc: x",
				text: "Hi <Ana>\r\nBcc: x.",
				html: "<p>&lt;Ana&gt;\r\nBcc: x</p>",
			},
		]);
		expect(memory.inApp.sent[0]?.content).toEqual({
			title: "Shipped",
			text: "Order a/1?",
			link: "/orders/a%2F1%3F",
		});
		expect(memory.sms.sent).toHaveLength(1);
		memory.clear();
		expect(memory.mail.sent).toHaveLength(0);
	});

	it("escapes what an html function reads (#372)", () => {
		const one = notificationOf({
			name: "one",
			blueprint: Order,
			channels: {
				mail: {
					subject: "s",
					text: "t",
					html: ({ buyer }) => `<b>${buyer.name}</b>`,
				},
			},
		});
		expect(contentOf(one, "mail", dataOf(one, input)).html).toStartWith(
			"<b>&lt;Ana&gt;",
		);
	});

	it("takes as a link only http(s) or a path of one slash (#372)", () => {
		const linked = notificationOf({
			name: "linked",
			blueprint: blueprintOf((ctx) => ({ url: ctx.string })),
			channels: { inApp: { title: "t", text: "t", link: "{{url}}" } },
		});
		const link = (url: string) =>
			contentOf(linked, "inApp", dataOf(linked, { url })).link;
		for (const url of ["/a?b=1", "https://a.test/x", "http://a.test"]) {
			expect(link(url)).toBe(url);
		}
		for (const url of [
			"//evil.test",
			"/\\evil.test",
			"/\t/evil.test",
			"javascript:alert(1)",
			"data:text/html,x",
			"evil.test",
			"https:evil.test",
		]) {
			expect(() => link(url)).toThrow(InvalidNotificationData);
		}
	});

	it("refuses what cannot be declared (#372)", () => {
		const declare =
			(channels: unknown, more: object = {}) =>
			() =>
				notificationOf({
					name: "bad",
					blueprint: Order,
					channels: channels as never,
					...more,
				});
		const sms = { sms: { text: "t" } };
		for (const refused of [
			declare({}),
			declare({ fax: { text: "t" } }),
			declare({ sms: {} }),
			declare({ sms: { text: "t", title: "t" } }),
			declare({ sms: { text: 1 } }),
			declare({ sms: { text: "{{#if orderId}}" } }),
			declare({ mail: { subject: "a\nb", text: "t" } }),
			declare(sms, { defaults: { mail: false } }),
			declare(sms, { name: "a:b" }),
		]) {
			expect(refused).toThrow(InvalidNotification);
		}
	});

	it("refuses data that does not fit, naming no value (#372)", () => {
		expect(() => dataOf(Shipped, { orderId: 4815162342 })).toThrow(
			InvalidNotificationData,
		);
		try {
			dataOf(Shipped, { orderId: 4815162342 });
		} catch (error) {
			expect(JSON.stringify(error)).not.toContain("4815162342");
		}
	});
});

for (const channel of CHANNELS) {
	channelContract(
		{ describe, it, expect },
		{ create: () => memoryNotifications()[channel], address: "a@b.test" },
	);
}
