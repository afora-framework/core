/** What changes when a revision takes the place of the published one. */
import type { Revision } from "./revisions";

const ahead = (at: string | undefined, now: string): string | undefined =>
	at !== undefined && at > now ? at : undefined;

/** With `scheduled`, the revision has times and `plan`. */
export const isScheduled = (revision: Revision): boolean =>
	typeof revision.plan === "function";

/**
 * `next` as the published revision of `entryId`, ready to store. An end still
 * ahead goes with what is public: the one of `next`, else the one of the
 * revision it takes the place of, so that no publication outlives it.
 */
export function goingLive(
	next: Revision,
	current: Revision | undefined,
	entryId: string,
	now: string,
	publishAt: string | undefined,
): Revision {
	const live = next.goLive(entryId, now);
	if (!isScheduled(live)) return live;
	const end = ahead(next.unpublishAt, now) ?? ahead(current?.unpublishAt, now);
	return live.plan(publishAt, end);
}

/** The one published before, ready to store: its end went to what took its place. */
export const replaced = (current: Revision): Revision =>
	isScheduled(current)
		? current.retire().plan(current.publishAt, undefined)
		: current.retire();
