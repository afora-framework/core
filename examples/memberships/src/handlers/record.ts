import { BillingNotice, Payment } from "../domain/entities";
import { RecordAnswerBase } from "../domain/record-answer.use-case";
import { apply } from "./reconcile.ts";

/**
 * Keeps what the gateway answered about one event: a `Payment` when it paid a
 * period that was not paid yet, for a plan of the catalog, else a
 * `BillingNotice`. It then changes no membership; the event of the record
 * does.
 *
 * An event that is recorded and still not handled was queued again: what
 * should have applied its record died, or could not. It is applied here, with
 * what the gateway says now. An answer with no event, asked by
 * `syncMembership`, is applied at once too.
 */
export class RecordAnswer extends RecordAnswerBase {
	override async execute() {
		const { payments, notices, memberships, plans, inbox } = this.dependencies;
		const { eventId, ...answer } = this.input;
		if (eventId === undefined) {
			await apply(this.dependencies, answer.membershipId, answer);
			return {};
		}
		const { status, plan, currentPeriodEnd } = answer;
		if (status === undefined) return {};
		// The lock makes two jobs of one event take turns, so only one records.
		const membership = await memberships.findById(answer.membershipId, {
			lock: true,
		});
		const event = await inbox.findById(eventId);
		if (event?.handled) return {};
		if (membership === undefined) {
			if (event) await inbox.patch(eventId, { handled: true });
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
