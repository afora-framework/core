import { DeliverEditionBase } from "../domain/deliver-edition.use-case";

/** Who the mail is from when `MAIL_FROM` is not set. */
const FROM = "news@memberships.example";

/**
 * Sends an edition to one member. Who is a member is read now and not when the
 * edition was queued, so one that ended since gets nothing. It runs outside any
 * transaction, so nothing waits for the mail server. A job runs at least once:
 * a process that stops after sending sends again.
 *
 * A module of its own, since `DispatchEdition` depends on the job that runs
 * this one.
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
		await mail.send({
			from: settings.MAIL_FROM ?? FROM,
			to: reader.email,
			// Runs of spaces, and the separators that are not control characters,
			// are made one space.
			subject: edition.title.replace(/\s+/g, " ").trim(),
			text: edition.body,
		});
		return {};
	}
}
