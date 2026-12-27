import type { JsonValue } from "../../json";

/** What a delivery does when its turn comes. */
export type DeliveryKind = "publish" | "subscription" | "job";

/**
 * `pending`: to run at `dueAt` (while one runs, `dueAt` is when its lease
 * ends). `held`: waits for the one before it in its chain. `done`: to remove
 * at `dueAt`. `dead`: gave up, kept until someone retries or discards it.
 */
export type DeliveryStatus = "pending" | "held" | "done" | "dead";

/** A delivery to store. */
export interface DeliveryDraft {
	readonly kind: DeliveryKind;
	readonly queue: string;
	/** The key of the publisher, or the name of the subscription or of the job. */
	readonly target: string;
	readonly payload: JsonValue;
	/** When it may run, as ISO 8601; now when omitted. */
	readonly dueAt?: string;
	/** Stores it once: a second draft with the same key is not stored. */
	readonly key?: string;
	/** Drafts of one write with the same chain are delivered in the order of the list. */
	readonly chain?: string;
}

/** What became of a draft. */
export interface DeliveryReceipt {
	/** The id of the delivery; that of the one already stored when `stored` is `false`. */
	readonly id: string;
	/** `false` when a delivery with the same `key` was there already. */
	readonly stored: boolean;
}

/** Stores deliveries, in the transaction of the call when it was made for one. */
export interface DeliveryWriter {
	/** Writes in the order of the list. A failure other than a repeated `key` rejects. */
	write(drafts: readonly DeliveryDraft[]): Promise<readonly DeliveryReceipt[]>;
}

/** What a handler is given. */
export interface DeliveryMessage {
	/** The same on every attempt: what a consumer deduplicates on. */
	readonly id: string;
	readonly kind: DeliveryKind;
	readonly queue: string;
	readonly target: string;
	readonly payload: JsonValue;
	/** The one it was stored with, when it has one. */
	readonly key?: string;
	/** 1 on the first. */
	readonly attempt: number;
	readonly maxAttempts: number;
	/** As ISO 8601. */
	readonly createdAt: string;
}
