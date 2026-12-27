import { currentTime } from "../clock";
import type { PublishedEvent } from "../event-policy/types/event-policy.interface";
import { eventFromStored } from "./payload";
import type { DeliveryRepository, DeliveryRow } from "./types/engine.interface";

/** An event an outbox still keeps, with the id its publisher got. */
export interface StoredEvent {
	readonly id: string;
	readonly topic: string;
	readonly event: PublishedEvent;
}

/** Reads again what an outbox gave a publisher. */
export interface StoredEvents {
	/**
	 * What `publisher` was given after the delivery `id`, of these `topics`,
	 * in order. It may repeat some from just before, and then the event of `id`
	 * in its place, so that the last one is never older; an id tells them.
	 * `undefined` when it cannot say, without saying why: the id is unknown,
	 * is of another publisher or topic, or its delivery is no longer kept, too
	 * much came after it, one since then was given up on, or the store failed.
	 */
	after(query: {
		readonly id: string;
		readonly publisher: string;
		/** @default "events" */
		readonly queue?: string;
		readonly topics: ReadonlySet<string>;
	}): Promise<readonly StoredEvent[] | undefined>;
}

const PAGE = 250;
/**
 * The most rows read for one call, of any topic of the queue and those of
 * `SLACK` included: whoever missed more reads the state again.
 */
const MAX_ROWS = 1000;
/**
 * A delivery is marked done after its publisher got it, so one published
 * after another can be marked before it, by another process: how far back the
 * read starts, in milliseconds.
 */
const SLACK = 5000;

type Query = Parameters<DeliveryRepository["findMany"]>[0];
type Due = { readonly gte: string } | { readonly lte: string };

const iso = (time: number): string => new Date(time).toISOString();

/**
 * Whether the publisher may have been given a pending delivery: it runs, it
 * was tried, or it was given up on and put back by hand, which leaves its
 * error and no attempts.
 */
const wasGiven = ({ attempts, claimedBy, lastError }: DeliveryRow): boolean =>
	attempts > 0 || (claimedBy ?? "") !== "" || (lastError ?? "") !== "";

/** The stored events of `repository`, which keeps a finished delivery for `retention` ms. @internal */
export function storedEventsOf(
	repository: DeliveryRepository,
	retention: number,
): StoredEvents {
	/** The rows of an index entry, or `undefined` when they are over the limit. */
	const rowsOf = async (
		queue: string,
		status: "pending" | "done" | "dead",
		dueAt: Due,
	): Promise<readonly DeliveryRow[] | undefined> => {
		const rows: DeliveryRow[] = [];
		for (;;) {
			const page = await repository.findMany({
				where: { queue, status, dueAt } as Query["where"],
				orderBy: [{ key: "dueAt" }],
				limit: PAGE,
				...(rows.length === 0 ? {} : { offset: rows.length }),
			});
			rows.push(...page);
			if (page.length < PAGE) return rows;
			if (rows.length >= MAX_ROWS) return undefined;
		}
	};

	return Object.freeze({
		async after({ id, publisher, queue = "events", topics }) {
			/** The event of `row`, when it is one of those asked for. */
			const eventOf = (row: DeliveryRow): StoredEvent | undefined => {
				if (
					row.kind !== "publish" ||
					row.target !== publisher ||
					// One of the endpoints of a publisher that has several.
					(row.payload as { endpoint?: unknown } | null)?.endpoint !== undefined
				) {
					return undefined;
				}
				const stored = eventFromStored(row.payload);
				return stored !== undefined && topics.has(stored.topic)
					? { id: row.id, ...stored }
					: undefined;
			};
			try {
				const last = await repository.findById(id);
				if (
					last === undefined ||
					last.queue !== queue ||
					// Never given to the publisher, so nobody has its id.
					last.attempts === 0 ||
					eventOf(last) === undefined
				) {
					return undefined;
				}
				const now = currentTime();
				// The date a finished delivery is removed says when it finished.
				const created = Date.parse(last.createdAt);
				const due = Date.parse(last.dueAt);
				const ended = due - retention;
				let since = created;
				if (last.status === "done" && due > 0) {
					// Kept under another retention, or about to be removed, as
					// others that came after it may have been.
					if (ended < created - SLACK || ended > now + SLACK || due <= now) {
						return undefined;
					}
					since = ended - SLACK;
				}
				// Those that run first, since one may finish between the reads.
				// Whatever their date: one that failed waits, and one whose worker
				// stopped is past it.
				const pending = await rowsOf(queue, "pending", { gte: iso(0) });
				// The next of its chain was not let go yet: at the start of the index.
				const owing = await rowsOf(queue, "done", { lte: iso(0) });
				const done = await rowsOf(queue, "done", {
					gte: iso(since + retention),
				});
				if (!pending || !owing || !done) return undefined;
				// Given up on since then: perhaps no publisher took it.
				for (const dueAt of [{ gte: iso(since) }, { lte: iso(0) }]) {
					const dead = await rowsOf(queue, "dead", dueAt);
					if (!dead || dead.some((row) => eventOf(row) !== undefined)) {
						return undefined;
					}
				}
				const events = new Map<string, StoredEvent>();
				for (const row of [...done, ...owing, ...pending.filter(wasGiven)]) {
					const event = eventOf(row);
					if (event !== undefined) events.set(event.id, event);
				}
				// It was read above, and is gone or given up on.
				if (!events.has(last.id)) return undefined;
				const given = [...events.values()];
				return given[0]?.id === last.id ? given.slice(1) : given;
			} catch {
				return undefined;
			}
		},
	} satisfies StoredEvents);
}
