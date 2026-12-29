import {
	BooleanProperty,
	blueprintOf,
	DateTime,
	optionalOf,
	recordOf,
	recordPluginOf,
	StringProperty,
} from "@afora/core";

/**
 * What a notice of the box holds. `unread` and `archived` say what `readAt`
 * and `archivedAt` say, for an index to find them by; `delivery` is the one
 * that wrote it, so that it is written once.
 */
export class InboxItemRecord extends recordOf(
	blueprintOf(() => ({
		owner: StringProperty,
		notification: StringProperty,
		title: StringProperty,
		text: StringProperty,
		link: optionalOf(StringProperty),
		readAt: optionalOf(DateTime),
		archivedAt: optionalOf(DateTime),
		unread: BooleanProperty,
		archived: BooleanProperty,
		delivery: StringProperty,
	})),
	{
		unique: ["delivery"],
		change: ["readAt", "archivedAt", "unread", "archived"],
	},
) {
	/** Marks it read, once. */
	markRead(at: string = new Date().toISOString()): this {
		if (!this.unread) return this;
		return this.set("unread", false).set("readAt", at);
	}

	/** Takes it out of the box. */
	putAway(at: string = new Date().toISOString()): this {
		if (this.archived) return this;
		return this.set("archived", true).set("archivedAt", at);
	}
}

/** The keys of a notice of the box, with `markRead` and `putAway`. */
export const InboxItem = recordPluginOf("inboxItem", InboxItemRecord, {
	description: "A notice of a box: what it says, and whether it was read.",
});
