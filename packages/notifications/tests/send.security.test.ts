import { describe, expect, it } from "bun:test";
import { blueprintOf, propertyOf } from "@afora/core";
import { Type } from "typebox";
import { notificationOf } from "../src/index";
import { shopOf } from "./send.fixtures";

const SECRET = "s3cr3t-marker-";

const Token = propertyOf({
	name: "token",
	schema: Type.String({ pattern: "^[a-z0-9-]+$" }),
	sensitive: true,
});

const Order = blueprintOf((ctx) => ({ orderId: ctx.string, token: Token }));

const Marked = notificationOf({
	name: "marked",
	blueprint: Order,
	channels: {
		mail: {
			subject: (data) => `${data.orderId} ${data.token}`,
			text: "t",
		},
		sms: { text: (data) => JSON.stringify(data) },
		push: { title: "t", body: (data) => String(data.token) },
	},
});

describe("sensitive data on the way to a channel", () => {
	it("is in no delivery row, log, span or error (#372)", async () => {
		const lines: unknown[] = [];
		const logger = { write: (entry: unknown) => void lines.push(entry) };
		const shop = shopOf({ notification: Marked as never, logger });
		const data = { orderId: "42", token: `${SECRET}1` };
		const bound = shop.App.useCases.NotifyMarked;
		await new bound({ to: ["ana"], data }).execute();
		shop.failing.set("sms", new Error("down"));
		await shop.drain();
		const errors: string[] = [];
		for (const wrong of [
			{ to: ["ana"], data: { orderId: 1, token: `${SECRET}2` } },
			{ to: ["ana"], data: { orderId: "1", token: `${SECRET}WRONG` } },
			{ to: [], data },
		]) {
			const call = async () => new bound(wrong).execute();
			await call().catch((error: Error) => {
				const { message, details, cause } = error as Error & {
					details?: unknown;
				};
				errors.push(JSON.stringify([message, details, String(cause)]));
			});
		}
		expect(errors).toHaveLength(3);
		const rows = await shop.rows();
		expect(rows).toHaveLength(3);
		for (const seen of [
			rows,
			lines,
			errors,
			shop.spans.requests.map(String),
			shop.spans.requests,
			shop.memory.mail.sent,
			shop.memory.push.sent,
		]) {
			expect(JSON.stringify(seen)).not.toContain(SECRET);
		}
		expect(lines.length).toBeGreaterThan(0);
		expect(shop.spans.requests.length).toBeGreaterThan(0);
	});
});
