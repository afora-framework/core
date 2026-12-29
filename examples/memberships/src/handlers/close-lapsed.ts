import { DateTime } from "@afora/core";
import { CloseLapsedBase } from "../domain/close-lapsed.use-case";
import { queueOnce } from "./queue-once.ts";

/** How long after its period an `active` membership is asked about. */
const LATE = 86_400_000;

/** How many memberships one query reads. */
const PAGE = 500;

/** Runs `each` on every item of every page `read` gives, one at a time. */
async function eachPage<Item>(
	read: (offset: number) => Promise<{ readonly items: readonly Item[] }>,
	each: (item: Item) => Promise<void>,
): Promise<void> {
	for (let offset = 0; ; offset += PAGE) {
		const { items } = await read(offset);
		for (const item of items) await each(item);
		if (items.length < PAGE) return;
	}
}

/**
 * Queues the reading of the gateway for each membership that should have
 * changed by now, one job for each, so that one that fails holds back no
 * other: those whose grace has ended, and the `active` ones whose period
 * passed with no word of a renewal, in case its event was lost. It changes
 * none by itself: `apply` does, with what the gateway says.
 *
 * A lapsed one is queued under the membership, so a finished job is replaced.
 * A late one is queued under the membership and the day: one that still pays
 * is asked about once a day.
 */
export class CloseLapsed extends CloseLapsedBase {
	override async execute() {
		const { memberships, deliveries, syncMembership } = this.dependencies;
		const now = DateTime.now().value as string;
		const late = new Date(Date.parse(now) - LATE).toISOString();
		await eachPage(
			(offset) =>
				memberships.findPage({
					where: { status: "grace", graceUntil: { lte: now } },
					orderBy: [{ key: "id" }],
					limit: PAGE,
					offset,
				}),
			async ({ id }) => {
				const membershipId = id as string;
				await queueOnce(
					deliveries,
					syncMembership,
					{ membershipId },
					membershipId,
				);
			},
		);
		await eachPage(
			(offset) =>
				memberships.findPage({
					where: { status: "active", paidThrough: { lte: late } },
					orderBy: [{ key: "id" }],
					limit: PAGE,
					offset,
				}),
			async ({ id }) => {
				const membershipId = id as string;
				await syncMembership.enqueue(
					{ membershipId },
					{ key: `${membershipId}/${now.slice(0, 10)}` },
				);
			},
		);
		return {};
	}
}
