import { describe, expect, it, test } from "bun:test";
import { recordedRunner } from "@afora/core/testing";
import { InvalidMail } from "@afora/mail";
import { mailContract, memoryMail } from "@afora/mail/testing";
import { recorded } from "../../../tests/support/record";

const recording = recordedRunner(
	recorded("mail-memory", { describe, it, expect }),
);
mailContract(recording.runner, {
	name: "memory",
	create: () => memoryMail(),
	received: (service, { id }) =>
		(service as ReturnType<typeof memoryMail>).outbox.find(
			(each) => each.id === id,
		)?.raw,
});

// Registered last, so it sees how every case above ended.
test("on memory every case of the mail kit asserts (#692)", () => {
	const { cases } = recording.report();
	expect(cases.length).toBeGreaterThan(15);
	expect(cases.filter(({ assertions }) => assertions === 0)).toEqual([]);
});

describe("memoryMail", () => {
	test("keeps each message in the outbox, with the envelope and the raw message, and clear() empties it (#330)", async () => {
		const mail = memoryMail({ from: "Shop@Example.com" });
		const { id } = await mail.send({
			to: "ana@example.com",
			bcc: "hidden@example.com",
			subject: "Hi",
			text: "Hello",
		});
		expect(mail.outbox).toHaveLength(1);
		const [sent] = mail.outbox;
		expect(sent?.id).toBe(id);
		expect(sent?.mail.from.address).toBe("shop@example.com");
		expect(sent?.envelope).toEqual({
			from: "shop@example.com",
			to: ["ana@example.com", "hidden@example.com"],
		});
		expect(sent?.raw).toContain(`Message-ID: <${id}>`);
		expect(sent?.raw).not.toContain("hidden@example.com");
		mail.clear();
		expect(mail.outbox).toEqual([]);
	});

	test("an invalid message reaches no outbox (#330)", async () => {
		const mail = memoryMail();
		await expect(
			mail.send({
				from: "a@example.com",
				to: "b@example.com",
				subject: "x\ny",
				text: "",
			}),
		).rejects.toBeInstanceOf(InvalidMail);
		expect(mail.outbox).toEqual([]);
	});

	test("the outbox a test holds does not change after more sends (#330)", async () => {
		const mail = memoryMail({ from: "a@example.com" });
		const before = mail.outbox;
		await mail.send({ to: "b@example.com", subject: "x", text: "" });
		expect(before).toEqual([]);
		expect(Object.isFrozen(mail.outbox)).toBe(true);
	});
});
