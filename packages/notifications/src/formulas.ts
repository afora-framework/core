import { listOf, StringProperty } from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import { NotificationPreference } from "./preference";
import { preferenceList, preferenceSet } from "./preference-use-cases";

const CALLER = { context: { userId: "subject" } } as const;
const options = { notifications: formulaOption("notifications") };

/** What a receiver chose, with `preferenceList` and `preferenceSet` for the caller. */
export const notificationPreferences = formulaOf("notificationPreferences", {
	version: "1.0.0",
	description:
		"Which channels of each notification its owner wants, read and changed by them alone.",
	options: {
		notifications: {
			type: "value",
			field: listOf(StringProperty, { minItems: 1 }),
		},
	},
	plugins: [NotificationPreference],
	indexes: { byOwner: { where: ["owner"] } },
	useCases: {
		preferenceList: {
			plugin: preferenceList,
			options,
			route: { method: "get", path: "" },
			access: CALLER,
		},
		preferenceSet: {
			plugin: preferenceSet,
			options,
			route: { method: "put", path: "" },
			access: CALLER,
		},
	},
	// A create that took its input could choose for somebody else.
	operations: { create: { omit: ["owner", "choice"] } },
});

/**
 * The formulas of notifications, the export the package.json names. After a
 * change, run `bun run catalog`, which writes it there as data.
 */
export const NotificationFormulas = formulaCatalogOf(notificationPreferences);

/**
 * The same formulas as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
export const formulas = formulaEntriesOf(NotificationFormulas, {
	module: "@afora/notifications",
	export: "NotificationFormulas",
});
