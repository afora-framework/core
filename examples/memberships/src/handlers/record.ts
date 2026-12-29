import { BillingNotice, Payment } from "../domain/entities";
import { RecordAnswerBase } from "../domain/record-answer.use-case";

/**
 * Keeps what the gateway answered about one event: a `Payment` when it paid a
 * period that was not paid yet, else a `BillingNotice`. It changes no
 * membership; the event of the record does.
 */
export class RecordAnswer extends RecordAnswerBase {
	override async execute() {
		const { payments, notices, memberships } = this.dependencies;
		const { eventId, currentPeriodEnd, status, ...about } = this.input;
		if (eventId === undefined || status === undefined) return {};
		// The lock makes two jobs of one event take turns, so only one records.
		const membership = await memberships.findById(about.membershipId, {
			lock: true,
		});
		if (
			membership === undefined ||
			(await payments.findById(eventId)) ||
			(await notices.findById(eventId))
		) {
			return {};
		}
		const answer = { id: eventId, ...about, status };
		const paid = membership.paidThrough;
		if (
			status === "active" &&
			currentPeriodEnd !== undefined &&
			(paid === undefined || Date.parse(currentPeriodEnd) > Date.parse(paid))
		) {
			await payments.create(
				new Payment({ ...answer, paidThrough: currentPeriodEnd }),
			);
		} else {
			await notices.create(new BillingNotice({ ...answer, currentPeriodEnd }));
		}
		return {};
	}
}
