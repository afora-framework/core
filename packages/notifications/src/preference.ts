import {
	BooleanProperty,
	blueprintOf,
	enumOf,
	recordOf,
	recordPluginOf,
	StringProperty,
} from "@afora/core";
import { CHANNELS } from "./channels";

/**
 * What a preference holds: whether its owner wants a notification over a
 * channel. `choice` is the three together, so that there is one of each.
 */
export class NotificationPreferenceRecord extends recordOf(
	blueprintOf(() => ({
		owner: StringProperty,
		notification: StringProperty,
		channel: enumOf(CHANNELS),
		enabled: BooleanProperty,
		choice: StringProperty,
	})),
	{ unique: ["choice"], change: ["enabled"] },
) {}

/** The keys of a preference. */
export const NotificationPreference = recordPluginOf(
	"notificationPreference",
	NotificationPreferenceRecord,
	{ description: "Whether its owner wants a notification over a channel." },
);
