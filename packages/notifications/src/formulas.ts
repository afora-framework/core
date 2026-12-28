import { eventOf, listOf, StringProperty } from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import { KEPT, OTHERS, OWNED } from "./guard";
import { InboxItem } from "./inbox";
import {
	inboxArchive,
	inboxList,
	inboxRead,
	inboxReadAll,
	inboxUnread,
} from "./inbox-use-cases";
import { NotificationPreference } from "./preference";
import { preferenceList, preferenceSet } from "./preference-use-cases";
import { PushSubscription } from "./push-subscription";
import { pushSubscribe, pushUnsubscribe } from "./push-use-cases";

const CALLER = OWNED.access;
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
	// `preferenceSet` alone makes and changes them, by its allowlist.
	operations: {
		create: {
			...OWNED,
			refused:
				'preferenceSet makes the preferences, of the notifications that may be chosen: leave "create" out of the actions',
		},
		get: OWNED,
		list: OWNED,
		update: {
			...OWNED,
			refused:
				'preferenceSet changes the preferences: leave "update" out of the actions',
		},
		delete: OWNED,
		...OTHERS,
	},
	keeps: KEPT,
} as const);

const topicOptions = { topic: formulaOption("topic") };
const byId = <const Path extends string>(path: Path) =>
	({ method: "post", path }) as const;

/** The box of each owner in the application, written by the job of a notification. */
export const inbox = formulaOf("inbox", {
	version: "1.0.0",
	description:
		"A box of notices for each owner, written by the delivery of a notification and read, archived and followed by them alone.",
	options: {
		/** The topic the command of the box publishes to, for its live queries. */
		topic: { type: "value", field: StringProperty, optional: true },
	},
	plugins: [InboxItem],
	indexes: {
		byBox: { where: ["owner", "archived"], orderBy: "createdAt" },
		byUnread: { where: ["owner", "archived", "unread"] },
	},
	events: (entity) => ({
		onCreate: eventOf("inboxNotified", entity),
		onUpdate: eventOf("inboxChanged", entity),
		onDelete: eventOf("inboxRemoved", entity),
	}),
	useCases: {
		inboxList: {
			plugin: inboxList,
			options: topicOptions,
			route: { method: "get", path: "/box" },
			access: CALLER,
		},
		inboxUnread: {
			plugin: inboxUnread,
			options: topicOptions,
			route: { method: "get", path: "/unread" },
			access: CALLER,
		},
		inboxReadAll: {
			plugin: inboxReadAll,
			route: byId("/read"),
			access: CALLER,
		},
		inboxRead: {
			plugin: inboxRead,
			route: byId("/{id}/read"),
			access: CALLER,
		},
		inboxArchive: {
			plugin: inboxArchive,
			route: byId("/{id}/archive"),
			access: CALLER,
		},
	},
	operations: {
		create: {
			...OWNED,
			refused:
				'the job of a notification writes the box: leave "create" out of the actions',
		},
		get: OWNED,
		list: OWNED,
		update: {
			...OWNED,
			refused:
				'inboxRead and inboxArchive change the box: leave "update" out of the actions',
		},
		delete: OWNED,
		...OTHERS,
	},
	keeps: KEPT,
} as const);

const hostsOption = { hosts: formulaOption("hosts") };

/** The devices of each owner that take push messages, for `webPushChannel`. */
export const pushSubscriptions = formulaOf("pushSubscriptions", {
	version: "1.0.0",
	description:
		"The devices of each owner that take push messages, subscribed and left by them alone.",
	options: {
		/** Hosts of push services besides the known ones. */
		hosts: { type: "value", field: listOf(StringProperty), optional: true },
	},
	plugins: [PushSubscription],
	indexes: { byOwner: { where: ["owner"], orderBy: "createdAt" } },
	sensitive: {
		endpoint: "the device is found by it, and the message is sent to it",
		p256dh: "the message is encrypted to it",
		auth: "the message is encrypted with it",
	},
	useCases: {
		pushSubscribe: {
			plugin: pushSubscribe,
			options: hostsOption,
			route: { method: "put", path: "" },
			access: CALLER,
		},
		pushUnsubscribe: {
			plugin: pushUnsubscribe,
			route: { method: "post", path: "/unsubscribe" },
			access: CALLER,
		},
	},
	operations: {
		create: {
			...OWNED,
			refused:
				'pushSubscribe keeps the devices, on the hosts of push services: leave "create" out of the actions',
		},
		get: OWNED,
		list: OWNED,
		update: {
			...OWNED,
			refused:
				'pushSubscribe changes the devices: leave "update" out of the actions',
		},
		delete: OWNED,
		...OTHERS,
	},
	keeps: KEPT,
} as const);

/**
 * The formulas of notifications, the export the package.json names. After a
 * change, run `bun run catalog`, which writes it there as data.
 */
export const NotificationFormulas = formulaCatalogOf(
	notificationPreferences,
	inbox,
	pushSubscriptions,
);

/**
 * The same formulas as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
export const formulas = formulaEntriesOf(NotificationFormulas, {
	module: "@afora/notifications",
	export: "NotificationFormulas",
});
