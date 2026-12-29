import { describe, expect, test } from "bun:test";
import { memoryMail } from "@afora/mail/testing";
import { worldOf } from "./harness.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

const HOUR = 3_600_000;

/** A draft of a writer, scheduled an hour from now. */
async function scheduled(world: World, title = "First") {
	const { token } = await world.writer("eve");
	const written = await world.fetch("POST", "/editions", {
		token,
		body: { title, body: "Hello, members." },
	});
	const id = written.body.edition.id as string;
	await world.fetch("POST", `/editions/${id}/schedule`, {
		token,
		body: { sendAt: new Date(world.now() + HOUR).toISOString() },
	});
	return id;
}

const recipients = (world: World) =>
	world.mails.outbox.map((sent) => sent.envelope.to.join()).sort();

async function send(world: World) {
	world.advance(HOUR);
	const report = await world.drain();
	expect([report.failed, report.dead]).toEqual([0, 0]);
}

describe("mail", () => {
	test("a member gets the edition at its time (#344)", async () => {
		const world = await worldOf();
		await world.member("ana");
		await world.subscriber("dan");
		// A line break cannot be in a subject, and must not lose the edition.
		await scheduled(world, "First\r\nedition");
		world.advance(HOUR - 1);
		await world.drain();
		expect(world.mails.outbox).toEqual([]);
		world.advance(1);
		await world.drain();
		expect(recipients(world)).toEqual(["ana@example.com"]);
		const [sent] = world.mails.outbox;
		expect(sent?.envelope.from).toBe("news@memberships.example");
		expect(sent?.mail.subject).toBe("First edition");
		expect(sent?.mail.text).toBe("Hello, members.");
	});

	test("a member in grace gets it (#344)", async () => {
		const world = await worldOf();
		const bia = await world.member("bia");
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", bia.subscription.id),
		);
		await world.drain();
		expect((await world.membershipOf(bia.reader.id)).status).toBe("grace");
		await scheduled(world);
		await send(world);
		expect(recipients(world)).toEqual(["bia@example.com"]);
	});

	test("an ended member gets nothing, ended between dispatch and delivery too (#344)", async () => {
		const world = await worldOf();
		const ana = await world.member("ana");
		const bia = await world.member("bia");
		const cid = await world.member("cid");
		await world.deliver(
			world.gateway.raise("subscription.cancelled", cid.subscription.id),
		);
		await world.drain();
		const editionId = await scheduled(world);
		// Queued for `ana` and `bia`, then `bia` ends before the job runs.
		await world.app.commands.Mailing.run("dispatch", { editionId });
		await world.app.repositories.Memberships.patch(bia.reader.id, {
			status: "ended",
		});
		await send(world);
		expect(recipients(world)).toEqual(["ana@example.com"]);
		expect(ana.reader.id).not.toBe(bia.reader.id);
	});

	test("a write goes on while a mail is being sent (#344)", async () => {
		const sending = Promise.withResolvers<void>();
		const sent = Promise.withResolvers<void>();
		const mails = memoryMail();
		const world = await worldOf({
			mails: {
				...mails,
				get outbox() {
					return mails.outbox;
				},
				send: async (message) => {
					sending.resolve();
					await sent.promise;
					return mails.send(message);
				},
			},
		});
		await world.member("ana");
		await scheduled(world);
		world.advance(HOUR);
		const draining = world.drain();
		await sending.promise;
		// With the send inside a transaction this never ends, and the test times out.
		const bia = await world.reader("bia");
		expect(bia.id).toBeString();
		sent.resolve();
		await draining;
		expect(mails.outbox).toHaveLength(1);
	});
});
