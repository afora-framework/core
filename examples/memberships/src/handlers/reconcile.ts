import { DateTime } from "@afora/core";
import { ActivateMembershipBase } from "../domain/activate-membership.use-case";
import { ReconcileNoticeBase } from "../domain/reconcile-notice.use-case";
import type { RecordAnswerBase } from "../domain/record-answer.use-case";
import type { GatewayAnswer } from "./membership.ts";

/** What `apply` needs of the use case that calls it. */
type Applying = Pick<
	RecordAnswerBase["dependencies"],
	"memberships" | "resync" | "logger"
>;

/**
 * Applies to a membership what the gateway answered when it was at
 * `revision`, in the transaction of the call. If the membership changed since,
 * the answer is old: nothing is applied and the gateway is asked again, about
 * the same subscription. A membership that was never activated holds no
 * subscription of its own to ask about.
 */
export async function apply(
	{ memberships, resync, logger }: Applying,
	membershipId: string,
	{ revision, ...answer }: GatewayAnswer & { readonly revision: number },
): Promise<void> {
	const membership = await memberships.findById(membershipId, { lock: true });
	if (membership === undefined) return;
	if (membership.revision !== revision) {
		await resync.enqueue({
			membershipId,
			subscriptionId: answer.subscriptionId,
		});
		return;
	}
	if (!membership.hear(answer, new Date(DateTime.now().value))) {
		logger.warn("membership-other-subscription-ignored", { membershipId });
	}
	await memberships.update(membership);
}

/** Applies what a `Payment` was recorded from. */
export class ActivateMembership extends ActivateMembershipBase {
	override async execute() {
		const payment = await this.dependencies.payments.findById(
			this.input.paymentId,
		);
		if (payment === undefined) return {};
		await apply(this.dependencies, payment.membershipId, {
			subscriptionId: payment.subscriptionId,
			status: payment.status,
			currentPeriodEnd: payment.paidThrough,
			revision: payment.revision,
		});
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
		await apply(this.dependencies, notice.membershipId, {
			subscriptionId: notice.subscriptionId,
			status: notice.status,
			currentPeriodEnd: notice.currentPeriodEnd,
			revision: notice.revision,
		});
		return {};
	}
}
