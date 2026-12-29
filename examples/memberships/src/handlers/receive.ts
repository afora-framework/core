import { TooManyEvents } from "../domain/exceptions";
import { ReceiveWebhookBase } from "../domain/receive-webhook.use-case";

/** How many events one request may carry. */
const MOST = 100;

/** A text of 1 to 256 characters, as a key of an entity is. */
const isKey = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= 256;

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
 * Queues the reading of each event that is not recorded yet. The job has no
 * key: one that died would keep it, and the same event sent again would be
 * lost. What keeps an event recorded once is the record itself, unique by its
 * `eventId`.
 */
export class ReceiveWebhook extends ReceiveWebhookBase {
	override async execute() {
		const { payments, notices, readEvent } = this.dependencies;
		const events: unknown = this.input.events;
		const items = Array.isArray(events) ? events : [];
		if (items.length > MOST) {
			throw new TooManyEvents({ source: "ReceiveWebhook" });
		}
		const outcomes: string[] = [];
		for (const item of items) {
			const ids = idsOf(item);
			if (ids === undefined) {
				outcomes.push("skipped");
			} else if (
				(await payments.findByEventId(ids.eventId)) ??
				(await notices.findByEventId(ids.eventId))
			) {
				outcomes.push("recorded");
			} else {
				await readEvent.enqueue(ids);
				outcomes.push("queued");
			}
		}
		return { outcomes };
	}
}
