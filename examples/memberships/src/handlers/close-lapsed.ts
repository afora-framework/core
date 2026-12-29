import { DateTime } from "@afora/core";
import { CloseLapsedBase } from "../domain/close-lapsed.use-case";

/** How many memberships one query reads. */
const PAGE = 500;

/**
 * Queues the reading of the gateway for each membership whose grace has ended,
 * one job for each, so that one that fails holds back no other. It ends none
 * by itself: a payment the gateway confirmed keeps the member, and `apply`
 * ends the rest.
 */
export class CloseLapsed extends CloseLapsedBase {
	override async execute() {
		const { memberships, syncMembership } = this.dependencies;
		const now = DateTime.now().value as string;
		for (let offset = 0; ; offset += PAGE) {
			const { items } = await memberships.findPage({
				where: { status: "grace", graceUntil: { lte: now } },
				orderBy: [{ key: "id" }],
				limit: PAGE,
				offset,
			});
			for (const { id } of items) {
				await syncMembership.enqueue({ membershipId: id as string });
			}
			if (items.length < PAGE) return {};
		}
	}
}
