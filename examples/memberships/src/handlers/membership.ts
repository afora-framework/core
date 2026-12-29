import { MembershipBase, MembershipEvents } from "../domain/membership.entity";

/** How long a member keeps the newsletter after a renewal was not paid. */
const GRACE = 7 * 86_400_000;

/** What the gateway says of a subscription, as `findSubscription` answered. */
export interface GatewayAnswer {
	readonly subscriptionId: string;
	/** Absent when the gateway does not know the subscription. */
	readonly status?: "active" | "past_due" | "incomplete" | "cancelled";
	/** The gateway's id of the plan of the subscription. */
	readonly plan?: string;
	/** ISO 8601, as the `dateTime` fields hold it. */
	readonly currentPeriodEnd?: string;
}

export class Membership extends MembershipBase {
	/**
	 * Applies what the gateway says at `now`. Every call adds 1 to `revision`,
	 * so that an answer asked before it can be told apart. `false` when the
	 * answer is of another subscription and was ignored.
	 *
	 * `planId` is the plan of the catalog that the gateway says the subscription
	 * has, never the one chosen at checkout: a paid subscription of a plan the
	 * catalog does not have activates nothing.
	 */
	hear(answer: GatewayAnswer, now: Date, planId?: string): boolean {
		this.change.revision(this.revision + 1);
		const inForce = this.status === "active" || this.status === "grace";
		if (inForce && answer.subscriptionId !== this.subscriptionId) return false;

		if (answer.status === "active" && planId !== undefined) {
			this.activate(answer, planId);
		} else if (this.status === "ended") return true;
		else if (answer.status === "cancelled" || this.lapsed(now)) this.end();
		else if (answer.status === "past_due" && this.status === "active") {
			this.change.status("grace");
			this.change.graceUntil(new Date(now.getTime() + GRACE).toISOString());
			this.emit(MembershipEvents.graceStarted);
		}
		return true;
	}

	private activate(answer: GatewayAnswer, planId: string): void {
		this.change.planId(planId);
		if (answer.currentPeriodEnd !== undefined) {
			this.change.paidThrough(answer.currentPeriodEnd);
		}
		if (this.status === "active") return;
		this.change.status("active");
		this.change.subscriptionId(answer.subscriptionId);
		this.change.graceUntil(undefined);
		this.emit(MembershipEvents.activated);
	}

	private lapsed(now: Date): boolean {
		return (
			this.status === "grace" &&
			this.graceUntil !== undefined &&
			Date.parse(this.graceUntil) <= now.getTime()
		);
	}

	private end(): void {
		this.change.status("ended");
		this.emit(MembershipEvents.ended);
	}
}
