import { DateTime } from "@afora/core";
import { ActivateMembershipBase } from "../domain/activate-membership.use-case";
import { ReconcileNoticeBase } from "../domain/reconcile-notice.use-case";
import type { RecordAnswerBase } from "../domain/record-answer.use-case";
import type { GatewayAnswer } from "./membership.ts";

/** What `apply` needs of the use case that calls it. */
type Applying = Pick<
	RecordAnswerBase["dependencies"],
	"memberships" | "plans" | "inbox" | "resync" | "logger"
>;

/**
 * Applies to a membership what the gateway answered when it was at
 * `revision`, in the transaction of the call. If the membership changed since,
 * the answer is old: nothing is applied and the gateway is asked again, about
 * the same subscription. A membership that was never activated holds no
 * subscription of its own to ask about.
 *
 * The event the answer is about, when there is one, is marked handled here,
 * unless it is still to be applied: an old answer, or a paid plan that the
 * catalog does not have yet.
 */
export async function apply(
	{ memberships, plans, inbox, resync, logger }: Applying,
	membershipId: string,
	{ revision, ...answer }: GatewayAnswer & { readonly revision: number },
	eventId?: string,
): Promise<void> {
	const handled = async () => {
		if (eventId !== undefined) {
			await inbox.patch(eventId, { handled: true });
		}
	};
	const membership = await memberships.findById(membershipId, { lock: true });
	if (membership === undefined) {
		if (eventId !== undefined) {
			logger.warn("membership-event-dropped", {
				eventId,
				reason: "no-membership",
			});
		}
		return handled();
	}
	if (membership.revision !== revision) {
		await resync.enqueue({
			membershipId,
			subscriptionId: answer.subscriptionId,
		});
		return;
	}
	const plan =
		answer.plan === undefined
			? undefined
			: await plans.findByGatewayPlanId(answer.plan);
	const now = new Date(DateTime.now().value);
	const heard = membership.hear(answer, now, plan?.id as string | undefined);
	if (!heard) {
		logger.warn("membership-other-subscription-ignored", { membershipId });
	}
	await memberships.update(membership);
	if (heard && answer.status === "active" && plan === undefined) {
		logger.warn("membership-plan-unknown", {
			membershipId,
			plan: answer.plan,
		});
		return;
	}
	await handled();
}

/** Applies what a `Payment` was recorded from. */
export class ActivateMembership extends ActivateMembershipBase {
	override async execute() {
		const payment = await this.dependencies.payments.findById(
			this.input.paymentId,
		);
		if (payment === undefined) return {};
		await apply(
			this.dependencies,
			payment.membershipId,
			{
				subscriptionId: payment.subscriptionId,
				status: payment.status,
				plan: payment.plan,
				currentPeriodEnd: payment.paidThrough,
				revision: payment.revision,
			},
			payment.eventId,
		);
		return {};
	}
}

/** Applies what a `BillingNotice` was recorded from. */
export class ReconcileNotice extends ReconcileNoticeBase {
	override async execute() {
		const notice = await this.dependencies.notices.findById(
			this.input.noticeId,
		);
		if (notice === undefined) return {};
		await apply(
			this.dependencies,
			notice.membershipId,
			{
				subscriptionId: notice.subscriptionId,
				status: notice.status,
				plan: notice.plan,
				currentPeriodEnd: notice.currentPeriodEnd,
				revision: notice.revision,
			},
			notice.eventId,
		);
		return {};
	}
}
