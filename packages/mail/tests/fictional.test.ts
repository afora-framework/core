import { describe, expect, it, test } from "bun:test";
import type { ContractRunner } from "@afora/core/testing";
import {
	type MailMessage,
	MailRejected,
	type MailService,
	mailServiceOf,
} from "@afora/mail";
import { mailContract } from "@afora/mail/testing";

/**
 * A fictitious provider written for this test: it delivers over its own
 * "API" (a map), gives ids of its own form, and is made with
 * `mailServiceOf`, as a third-party package would write one.
 */
const provider = new Map<string, string>();
let sequence = 0;
function fictionalMail(): MailService {
	return mailServiceOf({
		name: "fictional",
		async deliver(delivery) {
			if (delivery.envelope.to.includes("bounce@example.com")) {
				throw new MailRejected({
					source: "fictional",
					details: { service: "fictional", code: 550 },
				});
			}
			const id = `fic_${++sequence}`;
			provider.set(id, delivery.raw());
			return { id };
		},
	});
}

mailContract(
	{ describe, it, expect },
	{
		name: "a fictitious provider",
		create: () => fictionalMail(),
		received: (_service, { id }) => provider.get(id),
	},
);

test("the id is the provider's when deliver gives one (#330)", async () => {
	const { id } = await fictionalMail().send({
		from: "a@example.com",
		to: "b@example.com",
		subject: "x",
		text: "y",
	});
	expect(id).toStartWith("fic_");
});

test("an error that is not an Exception becomes MailTransportFailed with the cause (#330)", async () => {
	const cause = new Error("socket hang up");
	const mail = mailServiceOf({
		name: "flaky",
		deliver: async () => {
			throw cause;
		},
	});
	const error = await mail
		.send({
			from: "a@example.com",
			to: "b@example.com",
			subject: "x",
			text: "y",
		})
		.catch((caught) => caught);
	expect(error.name).toBe("MailTransportFailed");
	expect(error.layer).toBe("service");
	expect(error.cause).toBe(cause);
});

/** A runner that collects the cases, to run them here and list those that fail. */
function collecting() {
	const cases: { name: string; body: () => unknown }[] = [];
	const prefix: string[] = [];
	const runner: ContractRunner = {
		describe(name, body) {
			prefix.push(name);
			body();
			prefix.pop();
		},
		it(name, body) {
			cases.push({ name: [...prefix, name].join(" > "), body });
		},
		expect: (value) => ({
			toBe(expected) {
				if (!Object.is(value, expected))
					throw new Error(`${String(value)} is not ${String(expected)}`);
			},
			toEqual(expected) {
				if (!Bun.deepEquals(value, expected)) throw new Error("not equal");
			},
		}),
	};
	const failed = async () => {
		const names: string[] = [];
		for (const each of cases) {
			try {
				await each.body();
			} catch {
				names.push(each.name);
			}
		}
		return names;
	};
	return { runner, failed };
}

describe("the kit fails a service that skips the checks", () => {
	test("a service written without mailServiceOf, which writes what it is given, fails the injection, bcc and ASCII cases (#330)", async () => {
		const sent = new Map<string, string>();
		let n = 0;
		const naive = (): MailService => ({
			async send(message: MailMessage) {
				const id = `naive_${++n}`;
				const list = (value: unknown) => [value].flat().map(String).join(", ");
				sent.set(
					id,
					[
						`From: ${list(message.from)}`,
						`To: ${list(message.to)}`,
						...(message.bcc ? [`Bcc: ${list(message.bcc)}`] : []),
						`Subject: ${message.subject}`,
						"",
						message.text,
					].join("\r\n"),
				);
				return { id };
			},
		});
		const { runner, failed } = collecting();
		mailContract(runner, {
			name: "naive",
			create: naive,
			received: (_s, { id }) => sent.get(id),
		});
		const names = await failed();
		for (const fragment of [
			"a line break or NUL in the subject",
			"a line break or NUL in an address",
			"a line break or NUL in a header name or value",
			"a line break or NUL in an attachment name",
			"an address the email property rejects",
			"a reserved header",
			"more recipients than the limit",
			"bcc is in no header",
			"the message delivered is ASCII",
			"an attachment is delivered in base64",
		]) {
			expect(
				names.some((name) => name.includes(fragment)),
				fragment,
			).toBe(true);
		}
		expect(
			names.some((name) => name.includes("a valid message gives an id")),
		).toBe(false);
	});
});
