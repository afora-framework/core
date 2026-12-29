import { DateTime } from "@afora/core";
import { CloseLapsedBase } from "../domain/close-lapsed.use-case";

/** How many memberships one query reads. */
const PAGE = 500;

/**
 * Queues the reading of the gateway for each membership whose grace has ended,
 * one job for each, so that one that fails holds back no other. It ends none
 * by itself: a payment the gateway confirmed keeps the member, and `apply`
 * ends the rest.
 *
 * The job has the membership as its key, so that one that waits or is being
 * retried is not queued again at each run. A key is also held by a job that is
 * done or dead: such a job is deleted here and a new one takes its place.
 */
export class CloseLapsed extends CloseLapsedBase {
	override async execute() {
		const { memberships } = this.dependencies;
		const now = DateTime.now().value as string;
		for (let offset = 0; ; offset += PAGE) {
			const { items } = await memberships.findPage({
				where: { status: "grace", graceUntil: { lte: now } },
				orderBy: [{ key: "id" }],
				limit: PAGE,
				offset,
			});
			for (const { id } of items) await this.queue(id as string);
			if (items.length < PAGE) return {};
		}
	}

	private async queue(membershipId: string): Promise<void> {
		const { deliveries, syncMembership } = this.dependencies;
		const enqueue = () =>
			syncMembership.enqueue({ membershipId }, { key: membershipId });
		const job = await enqueue();
		if (job.stored) return;
		const held = await deliveries.findById(job.id);
		if (held?.status !== "done" && held?.status !== "dead") return;
		await deliveries.delete(held.id);
		await enqueue();
	}
}
