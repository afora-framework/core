import { BillingNotice, Payment } from "../domain/entities";
import { RecordAnswerBase } from "../domain/record-answer.use-case";
import { apply } from "./reconcile.ts";

/**
 * Keeps what the gateway answered about one event: a `Payment` when it paid a
 * period that was not paid yet, for a plan of the catalog, else a
 * `BillingNotice`. It then changes no membership; the event of the record
 * does. A call takes one of four paths:
 *
 * 1. An answer with no event, asked by `syncMembership`: applied at once.
 * 2. No status (the gateway does not know the subscription), or an event
 *    handled already: nothing. An event of no membership is marked handled.
 * 3. An event recorded and still not handled, so what should have applied its
 *    record died, or could not: applied here, with what the gateway says now.
 * 4. Else the record is made, and its event runs `activate` or `reconcile`.
 */
export class RecordAnswer extends RecordAnswerBase {
	override async execute() {
		const { payments, notices, memberships, plans, inbox, logger } =
			this.dependencies;
		const { eventId, ...answer } = this.input;
		if (eventId === undefined) {
			await apply(this.dependencies, answer.membershipId, answer);
			return {};
		}
		const { status, plan, currentPeriodEnd } = answer;
		if (status === undefined) {
			logger.warn("membership-event-subscription-unknown", { eventId });
			return {};
		}
		// The lock makes two jobs of one event take turns, so only one records.
		const membership = await memberships.findById(answer.membershipId, {
			lock: true,
		});
		const event = await inbox.findById(eventId);
		if (event?.handled) return {};
		if (membership === undefined) {
			if (event) {
				logger.warn("membership-event-dropped", {
					eventId,
					reason: "no-membership",
				});
				await inbox.patch(eventId, { handled: true });
			}
			return {};
		}
		if (
			(await payments.findByEventId(eventId)) ||
			(await notices.findByEventId(eventId))
		) {
			if (event) {
				await apply(this.dependencies, answer.membershipId, answer, eventId);
			}
			return {};
		}
		const { currentPeriodEnd: _, ...about } = answer;
		const record = { eventId, ...about, status };
		const paid = membership.paidThrough;
		if (
			status === "active" &&
			plan !== undefined &&
			(await plans.findByGatewayPlanId(plan)) &&
			currentPeriodEnd !== undefined &&
			(paid === undefined || Date.parse(currentPeriodEnd) > Date.parse(paid))
		) {
			await payments.create(
				new Payment({ ...record, plan, paidThrough: currentPeriodEnd }),
			);
		} else {
			await notices.create(new BillingNotice({ ...record, currentPeriodEnd }));
		}
		return {};
	}
}
