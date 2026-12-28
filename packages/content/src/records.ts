import { blueprintOf, recordOf, recordPluginOf } from "@afora/core";

/** The keys `revisioned` adds, which only its use cases write. */
export const REVISION_KEYS = [
	"number",
	"numberKey",
	"values",
	"author",
	"liveOf",
	"publishedAt",
] as const;

/** What `revisioned` adds: one stored version of an entry. */
export class RevisionedRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** 1, 2, ... for each entry. */
		number: ctx.integer({ min: 1 }),
		/** `<entryId>:<number>`: what keeps a number one revision. */
		numberKey: ctx.string,
		/** The keys the entry declares, as they were. */
		values: ctx.json,
		/** The caller who made it. */
		author: ctx.optional.string,
		/** The id of the entry, on its published revision alone: one live per entry. */
		liveOf: ctx.optional.string,
		/** When it was last published. */
		publishedAt: ctx.optional.dateTime,
	})),
	{ unique: ["numberKey", "liveOf"] },
) {
	/** Makes it the live revision of `entryId`. */
	goLive(entryId: string, at: string): this {
		return this.set("liveOf", entryId).set("publishedAt", at);
	}

	/** Takes it out of the public answer. */
	retire(): this {
		return this.set("liveOf", undefined);
	}
}

/** The number, the values and the publication of a revision. */
export const Revisioned = recordPluginOf("revisioned", RevisionedRecord, {
	description:
		"One stored version of an entry: its number, its values and whether it is the published one.",
});
