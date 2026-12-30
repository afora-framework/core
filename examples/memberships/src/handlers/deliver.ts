import { Exception } from "@afora/core";
import { MailRejected } from "@afora/mail";
import { DeliverEditionBase } from "../domain/deliver-edition.use-case";

/** Who the mail is from when `MAIL_FROM` is not set. */
const FROM = "news@memberships.example";

/**
 * Sends an edition to one member. Who is a member is read now and not when the
 * edition was queued, so one that ended since gets nothing. It runs outside any
 * transaction, so nothing waits for the mail server. A job runs at least once:
 * a process that stops after sending sends again.
 */
export class DeliverEdition extends DeliverEditionBase {
	override async execute() {
		const { editions, memberships, users, mail, settings } = this.dependencies;
		const { editionId, membershipId } = this.input;
		const membership = await memberships.findById(membershipId);
		if (membership?.status !== "active" && membership?.status !== "grace") {
			return {};
		}
		const edition = await editions.findById(editionId);
		const reader = await users.findById(membershipId);
		if (edition === undefined || reader === undefined) return {};
		const message = {
			from: settings.MAIL_FROM ?? FROM,
			to: reader.email,
			// Runs of spaces, and the separators that are not control characters,
			// are made one space.
			subject: edition.title.replace(/\s+/g, " ").trim(),
			text: edition.body,
		};
		try {
			await mail.send(message);
		} catch (error) {
			// The details of a refusal name the recipient, and what is thrown
			// here is logged: only the reply code goes up.
			if (error instanceof Exception && error.is(MailRejected)) {
				const { code } = error.details as { readonly code: number };
				throw new Error(`The mail server refused the message (${code}).`);
			}
			throw error;
		}
		return {};
	}
}
