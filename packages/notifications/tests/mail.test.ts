import { describe, expect, it } from "bun:test";
import { DeliveryRejected } from "@afora/core/experimental";
import { MailRejected, MailTransportFailed, mailServiceOf } from "@afora/mail";
import { memoryMail } from "@afora/mail/testing";
import { mailChannel } from "../src/mail";
import { channelContract } from "../src/testing";

const message = {
	id: "1",
	notification: "orderShipped",
	receiver: "ana",
	address: "ana@example.com",
	content: { subject: "Shipped", text: "On its way.", html: "<p>Yes</p>" },
};

/** The error of a send through a mail service that fails with `thrown`. */
async function failing(thrown: Error, address = message.address) {
	const service = mailServiceOf({
		name: "failing",
		from: "shop@example.com",
		async deliver() {
			throw thrown;
		},
	});
	return mailChannel(service)
		.send({ ...message, address })
		.then(
			() => undefined,
			(error: unknown) => error as Error,
		);
}

const rejected = (code: number, recipient?: string) =>
	new MailRejected({
		source: "failing",
		details: {
			service: "failing",
			code,
			reply: "no user ana@example.com",
			...(recipient === undefined ? {} : { recipient }),
		},
	});

describe("the mail channel", () => {
	it("sends what was rendered to the address, over @afora/mail (#372)", async () => {
		const mail = memoryMail();
		await mailChannel(mail, { from: "shop@example.com" }).send(message);
		expect(mail.outbox).toHaveLength(1);
		expect(mail.outbox[0]?.envelope.to).toEqual(["ana@example.com"]);
		expect(mail.outbox[0]?.mail).toMatchObject(message.content);
	});

	it("gives up on an address that is gone, and names neither it nor the reply (#372)", async () => {
		for (const error of [
			await failing(rejected(550, "ana@example.com")),
			await failing(new Error("unused"), "not an address"),
		]) {
			expect(error).toBeInstanceOf(DeliveryRejected);
			const said = `${error?.message} ${JSON.stringify(error)}`;
			expect(said).not.toContain("ana@example.com");
			expect(said).not.toContain("not an address");
		}
	});

	it("tries again what may pass later (#372)", async () => {
		for (const thrown of [
			rejected(450, "ana@example.com"),
			// The server refused the sender or the login: not the receiver's fault.
			rejected(535),
		]) {
			expect((await failing(thrown))?.name).toBe("MailRejected");
		}
		expect((await failing(new Error("reset")))?.name).toBe(
			new MailTransportFailed({
				source: "x",
				details: { service: "x", reason: "x" },
			}).name,
		);
	});
});

channelContract(
	{ describe, it, expect },
	{
		create: () => mailChannel(memoryMail(), { from: "shop@example.com" }),
		address: "ana@example.com",
		gone: "not an address",
	},
);
