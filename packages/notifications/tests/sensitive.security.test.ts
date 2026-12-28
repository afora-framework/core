import { describe, expect, it } from "bun:test";
import { blueprintOf, propertyOf, recordOf } from "@afora/core";
import { Type } from "typebox";
import {
	CHANNELS,
	InvalidNotification,
	notificationOf,
	type Template,
} from "../src/index";
import { contentOf, dataOf } from "../src/render";
import { memoryNotifications } from "../src/testing";

const SECRET = "s3cr3t-marker-";

const Token = propertyOf({
	name: "token",
	schema: Type.String(),
	sensitive: true,
});

/** `apiKey` is sensitive by what the record declares. */
class Device extends recordOf(
	blueprintOf((ctx) => ({ label: ctx.text, apiKey: ctx.text })),
	{ sensitive: ["apiKey"] },
) {}

const Data = blueprintOf((ctx) => ({
	name: ctx.string,
	token: Token,
	tokens: ctx.listOf(Token),
	nested: blueprintOf(() => ({ token: Token })),
	items: ctx.listOf(blueprintOf((c) => ({ token: Token, title: c.string }))),
	device: Device,
	// The blueprint of a record, used outside it.
	spare: Device.blueprint,
	devices: ctx.listOf(Device),
	lost: ctx.optionalOf(Device),
	way: ctx.variantOf("kind", {
		link: blueprintOf((c) => ({ url: c.string, token: Token })),
		code: blueprintOf((c) => ({ digits: c.string })),
	}),
}));

const input = {
	name: "Ana",
	token: `${SECRET}1`,
	tokens: [`${SECRET}2`],
	nested: { token: `${SECRET}3` },
	items: [{ token: `${SECRET}4`, title: "one" }],
	device: new Device({ label: "phone", apiKey: `${SECRET}5` }),
	spare: { label: "spare", apiKey: `${SECRET}6` },
	devices: [new Device({ label: "old", apiKey: `${SECRET}7` })],
	lost: new Device({ label: "lost", apiKey: `${SECRET}9` }),
	way: { kind: "link", url: "u", token: `${SECRET}8` },
};

const PATHS = [
	"token",
	"tokens",
	"nested.token",
	"device.apiKey",
	"spare.apiKey",
	"lost.apiKey",
	"way.token",
];

/** Writes all it can read, and what a key it cannot read gives. */
// biome-ignore lint/suspicious/noExplicitAny: reads what its type says is there
const greedy: Template<any> = (data) =>
	[
		JSON.stringify(data),
		data.token,
		data.tokens,
		data.nested.token,
		data.items[0].token,
		data.device.apiKey,
		data.spare.apiKey,
		data.devices[0].apiKey,
		data.way.token,
	]
		.map(String)
		.join("|");

const Greedy = notificationOf({
	name: "greedy",
	blueprint: Data,
	channels: {
		mail: { subject: greedy, text: greedy, html: greedy },
		inApp: { title: greedy, text: greedy },
		push: { title: greedy, body: greedy },
		sms: { text: greedy },
	},
});

describe("sensitive data in a notification", () => {
	it("is refused in a string template, at any depth (#372)", () => {
		for (const path of PATHS) {
			expect(() =>
				notificationOf({
					name: "leaky",
					blueprint: Data,
					channels: { sms: { text: `it is {{ ${path} }}` } },
				}),
			).toThrow(InvalidNotification);
		}
	});

	it("is not in the data, nor in what any channel gets (#372)", async () => {
		const data = dataOf(Greedy, input);
		expect(JSON.stringify(data)).not.toContain(SECRET);
		expect(JSON.stringify(data)).not.toContain("********");
		expect(data).toMatchObject({
			name: "Ana",
			items: [{ title: "one" }],
			device: { label: "phone" },
			spare: { label: "spare" },
			devices: [{ label: "old" }],
			way: { kind: "link", url: "u" },
		});
		const memory = memoryNotifications();
		for (const channel of CHANNELS) {
			await memory[channel].send({
				id: "1",
				notification: "greedy",
				receiver: "ana",
				address: "a@b.test",
				content: contentOf(Greedy, channel, data) as never,
			});
			const sent = JSON.stringify(memory[channel].sent);
			expect(sent).not.toContain(SECRET);
			expect(sent).toContain("undefined|undefined");
		}
	});

	it("is not in the error of data that does not fit, nor of a template (#372)", () => {
		const thrown = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				const { message, details, cause } = error as Error & {
					details?: unknown;
				};
				return JSON.stringify([message, details, String(cause)]);
			}
			throw new Error("Expected it to throw.");
		};
		expect(thrown(() => dataOf(Greedy, { ...input, name: 1 }))).not.toContain(
			SECRET,
		);
		const broken = notificationOf({
			name: "broken",
			blueprint: Data,
			channels: {
				sms: {
					text: (data) => {
						throw new Error(JSON.stringify(data));
					},
				},
			},
		});
		expect(
			thrown(() => contentOf(broken, "sms", dataOf(broken, input))),
		).not.toContain(SECRET);
	});

	it("is left out at run time when it was declared sensitive afterwards (#372)", () => {
		const Late = blueprintOf((ctx) => ({ code: ctx.string }));
		const late = notificationOf({
			name: "late",
			blueprint: Late,
			channels: { sms: { text: "code {{code}}" } },
		});
		class Holder extends recordOf(Late, { sensitive: ["code"] }) {}
		expect(Holder.options.sensitive).toContain("code");
		const data = dataOf(late, { code: `${SECRET}9` });
		expect(contentOf(late, "sms", data).text).toBe("code ");
	});

	it("refuses a string template that names no one value (#372)", () => {
		for (const path of ["nope", "items", "items.title", "way", "device"]) {
			expect(() =>
				notificationOf({
					name: "wrong",
					blueprint: Data,
					channels: { sms: { text: `{{${path}}}` } },
				}),
			).toThrow(InvalidNotification);
		}
		for (const path of ["name", "device.label", "way.kind", "way.digits"]) {
			notificationOf({
				name: "fine",
				blueprint: Data,
				channels: { sms: { text: `{{${path}}}` } },
			});
		}
	});
});
