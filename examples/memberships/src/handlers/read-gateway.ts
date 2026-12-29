import { PaymentNotFound, type Subscription } from "@afora/payments";
import { ReadEventBase } from "../domain/read-event.use-case";
import { SyncMembershipBase } from "../domain/sync-membership.use-case";

/** What `ask` answers, or `undefined` when the gateway does not know it. */
async function known(
	ask: () => Promise<Subscription>,
): Promise<Subscription | undefined> {
	try {
		return await ask();
	} catch (error) {
		if (error instanceof PaymentNotFound) return undefined;
		throw error;
	}
}

/**
 * Finds whose membership an event is about, and queues what the gateway says
 * of it now. It runs outside any transaction, so nothing waits for the
 * gateway. The gateway is asked twice: the first answer says whose it is, and
 * only one asked after the revision was read counts.
 */
export class ReadEvent extends ReadEventBase {
	override async execute() {
		const { memberships, payments, recordAnswer } = this.dependencies;
		const { eventId, subscriptionId } = this.input;
		const ask = () => payments.findSubscription(subscriptionId);
		const reference = (await known(ask))?.reference;
		if (reference === undefined) return {};
		const membership = await memberships.findById(reference);
		if (membership === undefined) return {};
		const now = await known(ask);
		if (now === undefined || now.reference !== reference) return {};
		await recordAnswer.enqueue({
			eventId,
			membershipId: reference,
			subscriptionId,
			status: now.status,
			currentPeriodEnd: now.currentPeriodEnd?.toISOString(),
			revision: membership.revision,
		});
		return {};
	}
}

/**
 * Queues what the gateway says of a membership's subscription now, or of the
 * one given: the one an answer was refused about, which the membership may not
 * hold yet. It runs outside any transaction.
 */
export class SyncMembership extends SyncMembershipBase {
	override async execute() {
		const { memberships, payments, recordAnswer } = this.dependencies;
		const { membershipId } = this.input;
		const membership = await memberships.findById(membershipId);
		const subscriptionId =
			this.input.subscriptionId ?? membership?.subscriptionId;
		if (membership === undefined || subscriptionId === undefined) return {};
		const now = await known(() => payments.findSubscription(subscriptionId));
		if (now !== undefined && now.reference !== membershipId) return {};
		await recordAnswer.enqueue({
			membershipId,
			subscriptionId,
			status: now?.status,
			currentPeriodEnd: now?.currentPeriodEnd?.toISOString(),
			revision: membership.revision,
		});
		return {};
	}
}
