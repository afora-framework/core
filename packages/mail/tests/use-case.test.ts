import { expect, test } from "bun:test";
import { applicationOf, blueprintOf, useCaseOf } from "@afora/core";
import { Mail, MailMessageBlueprint, MailResultBlueprint } from "@afora/mail";
import { memoryMail } from "@afora/mail/testing";

class SendWelcome extends useCaseOf({
	name: "SendWelcome",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email, name: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	dependencies: { mail: Mail },
}) {
	override async execute({ mail = this.dependencies.mail } = {}) {
		return mail.send({
			from: { name: "Shop", address: "no-reply@shop.example" },
			to: this.input.email,
			subject: `Welcome, ${this.input.name}`,
			text: "Your account is ready.",
		});
	}
}

test("a use case that sends mail runs with no network through execute({ mail: memoryMail() }) (#330)", async () => {
	const mail = memoryMail();
	const { id } = await new SendWelcome({
		email: "ana@example.com",
		name: "Ana",
	}).execute({ mail });
	expect(mail.outbox).toHaveLength(1);
	expect(mail.outbox[0]?.id).toBe(id);
	expect(mail.outbox[0]?.mail.subject).toBe("Welcome, Ana");
});

test("an application binds the service under mail, and a test replaces it (#330)", async () => {
	const outbox = memoryMail();
	const App = applicationOf({
		name: "shop",
		useCases: { SendWelcome },
		services: { mail: () => outbox },
	});
	await new App.useCases.SendWelcome({
		email: "bia@example.com",
		name: "Bia",
	}).execute();
	expect(outbox.outbox.map((each) => each.envelope.to)).toEqual([
		["bia@example.com"],
	]);
	expect(App.describe().services).toEqual({ mail: { from: "shop" } });
});

test("a use case takes a message as input through MailMessageBlueprint and answers with MailResultBlueprint (#330)", async () => {
	class Forward extends useCaseOf({
		name: "Forward",
		blueprint: MailMessageBlueprint,
		response: MailResultBlueprint,
		dependencies: { mail: Mail },
	}) {
		override async execute({ mail = this.dependencies.mail } = {}) {
			return mail.send(this.input);
		}
	}
	const mail = memoryMail({ from: "shop@example.com" });
	await new Forward({
		to: ["Ana@Example.com"],
		subject: "Hi",
		text: "Hello",
		attachments: [{ filename: "a.txt", content: "aGk=", encoding: "base64" }],
	}).execute({ mail });
	expect(mail.outbox[0]?.mail.to).toEqual([{ address: "ana@example.com" }]);
	expect(
		new TextDecoder().decode(mail.outbox[0]?.mail.attachments[0]?.content),
	).toBe("hi");
	expect(
		MailMessageBlueprint.safeParse({
			to: ["not-an-address"],
			subject: "",
			text: "",
		}).issues,
	).toBeDefined();
});
