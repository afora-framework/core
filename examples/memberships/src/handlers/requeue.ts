import { DateTime } from "@afora/core";
import { RequeueEventsBase } from "../domain/requeue-events.use-case";
import { queueOnce } from "./queue-once.ts";

/** How long an event waits, not handled, before it is queued again. */
export const RETRY = 3_600_000;

/** How many events one query reads. */
const PAGE = 500;

/**
 * Queues again the reading of each event that nothing has handled yet, one
 * waiting job for each, for as long as it takes. The gateway was told the
 * event is kept and will not send it again, so this is what stands between a
 * long outage, or a dead job, and a payment that is never applied.
 */
export class RequeueEvents extends RequeueEventsBase {
	override async execute() {
		const { inbox, deliveries, readEvent } = this.dependencies;
		const now = Date.parse(DateTime.now().value as string);
		const later = new Date(now + RETRY).toISOString();
		for (;;) {
			// What is queued leaves the filter, so the first page is always next.
			const { items } = await inbox.findPage({
				where: {
					handled: false,
					retryAt: { lte: new Date(now).toISOString() },
				},
				orderBy: [{ key: "id" }],
				limit: PAGE,
			});
			for (const { id, subscriptionId } of items) {
				const eventId = id as string;
				await queueOnce(
					deliveries,
					readEvent,
					{ eventId, subscriptionId },
					eventId,
				);
				await inbox.patch(eventId, { retryAt: later });
			}
			if (items.length < PAGE) return {};
		}
	}
}
