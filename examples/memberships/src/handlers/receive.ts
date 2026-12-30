import { DateTime } from "@afora/core";
import { GatewayEvent } from "../domain/entities";
import { TooManyEvents } from "../domain/exceptions";
import { ReceiveWebhookBase } from "../domain/receive-webhook.use-case";
import { queueOnce } from "./queue-once.ts";
import { RETRY } from "./requeue.ts";

/** How many events one request may carry. */
const MOST = 100;

/** A text of 1 to 256 characters, none of them a control character. */
const isKey = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length > 0 &&
	value.length <= 256 &&
	!/\p{Cc}/u.test(value);

/**
 * What an item of the webhook says it is about, or `undefined` when it does
 * not say: only its ids are read, since the gateway is asked for the rest.
 * An event of a connected account is not one of this application.
 */
function idsOf(item: unknown) {
	if (typeof item !== "object" || item === null) return undefined;
	const { id, account, subscription, subscriptionId } = item as {
		readonly id?: unknown;
		readonly account?: unknown;
		readonly subscription?: { readonly id?: unknown } | null;
		readonly subscriptionId?: unknown;
	};
	const about = subscription?.id ?? subscriptionId;
	if (account !== undefined || !isKey(id) || !isKey(about)) return undefined;
	return { eventId: id, subscriptionId: about };
}

/**
 * Keeps each event and queues its reading, in one transaction: the 200 says
 * the event is kept, not that it was applied. One that is not handled yet,
 * sent again, is queued again. `recorded` is one that was handled.
 */
export class ReceiveWebhook extends ReceiveWebhookBase {
	override async execute() {
		const { inbox, deliveries, readEvent, logger } = this.dependencies;
		const events: unknown = this.input.events;
		const items = Array.isArray(events) ? events : [];
		if (items.length > MOST) {
			throw new TooManyEvents({ source: "ReceiveWebhook" });
		}
		const retryAt = new Date(
			Date.parse(DateTime.now().value as string) + RETRY,
		).toISOString();
		const outcomes: string[] = [];
		for (const item of items) {
			const ids = idsOf(item);
			if (ids === undefined) {
				outcomes.push("skipped");
				continue;
			}
			const { eventId, subscriptionId } = ids;
			const kept = await inbox.findById(eventId);
			if (kept?.handled) {
				outcomes.push("recorded");
				continue;
			}
			if (kept === undefined) {
				await inbox.create(
					new GatewayEvent({
						id: eventId,
						subscriptionId,
						handled: false,
						retryAt,
					}),
				);
			}
			await queueOnce(deliveries, readEvent, ids, eventId);
			outcomes.push("queued");
		}
		// The gateway is answered 200 and does not send these again.
		const skipped = outcomes.filter((each) => each === "skipped").length;
		if (skipped > 0) logger.warn("webhook-items-skipped", { skipped });
		return { outcomes };
	}
}
