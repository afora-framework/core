import {
	BooleanProperty,
	blueprintBuilderOf,
	blueprintOf,
	Exception,
	ExceptionLayers,
	enumOf,
	listOf,
	StringProperty,
	useCasePluginOf,
} from "@afora/core";
import { CHANNELS } from "./channels";
import { checkFormulas, tenantOf } from "./guard";

const fields = blueprintBuilderOf();
const Caller = blueprintOf((ctx) => ({ userId: ctx.string({ min: 1 }) }));

/** One choice, as the caller reads it. */
const Choice = fields(() => ({
	notification: StringProperty,
	channel: enumOf(CHANNELS),
	enabled: BooleanProperty,
}));

interface Row {
	readonly notification: string;
	readonly channel: (typeof CHANNELS)[number];
	readonly enabled: boolean;
	readonly change: { enabled(value: boolean): void };
}

interface Preferences {
	findMany(query: {
		where: { owner: string; notification: { in: readonly string[] } };
		limit: number;
	}): Promise<readonly Row[]>;
}

interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

const shown = ({ notification, channel, enabled }: Row) => ({
	notification,
	channel,
	enabled,
});

const choiceOf = (owner: string, notification: string, channel: string) =>
	JSON.stringify([owner, notification, channel]);

/** What a notice lets its receiver choose. */
interface Offered {
	readonly name: string;
	readonly mutable: boolean;
	readonly channels: readonly string[];
}

/** The notices that read the preferences of an entity, by `notifierOf`. */
const offeredBy = new WeakMap<object, Map<string, Offered>>();

/** Says that `notice` reads the preferences of `entity`. */
export function offerPreferences(entity: object, notice: Offered): void {
	const known = offeredBy.get(entity) ?? new Map<string, Offered>();
	offeredBy.set(entity, known.set(notice.name, notice));
}

/**
 * Refuses, as an input that is not valid, a choice no send would follow: of a
 * notice that cannot be turned off, of a channel it does not have, or of a
 * name no notice reading these preferences has. With no notice made yet, the
 * list of the formula alone holds.
 */
function checkChoice(
	entity: object,
	notification: string,
	channel: string,
): void {
	const known = offeredBy.get(entity);
	if (known === undefined) return;
	const notice = known.get(notification);
	const refused = !notice
		? ([
				"notification",
				"No notice of this name reads the preferences.",
			] as const)
		: !notice.mutable
			? (["notification", "This notice cannot be turned off."] as const)
			: notice.channels.includes(channel)
				? undefined
				: (["channel", "This notice has no such channel."] as const);
	if (refused === undefined) return;
	const [key, message] = refused;
	throw new Exception({
		layer: ExceptionLayers.UseCase,
		name: "InvalidUseCaseInput",
		source: "preferenceSet",
		message: `Invalid UseCase input: "${key}" ${message}`,
		details: {
			issues: [
				{ code: "custom", path: [key], message, source: "preferenceSet" },
			],
		},
	});
}

/** The notifications a receiver may choose about: the option of the formula. */
const chosenOf = (options: Readonly<Record<string, unknown>>) =>
	options.notifications as readonly [string, ...string[]];

/** The choices of the caller. */
export const preferenceList = useCasePluginOf("preferenceList", {
	description: "The notification preferences of the caller.",
	requires: {
		actions: ["findMany"],
		plugins: ["notificationPreference"],
	},
	compile: (target, { name, notifications, ...settings }) => {
		checkFormulas(target, "notificationPreferences");
		const offered = chosenOf({ notifications });
		const list = async (owner: string, { dependencies }: Run) => {
			const rows = await (dependencies.repository as Preferences).findMany({
				where: { owner, notification: { in: offered } },
				limit: offered.length * CHANNELS.length,
			});
			return rows.map(shown);
		};
		return {
			...settings,
			name:
				(name as string | undefined) ?? `PreferenceList${target.entityName}`,
			context: Caller,
			blueprint: fields(() => ({})),
			response: fields(() => ({ items: listOf(Choice) })),
			dependencies: { repository: target.repository },
			steps: [
				{ run: "list", fn: list, args: ["$context.userId"], as: "items" },
				{ return: { items: "$items" } },
			],
		} as never;
	},
});

/** Turns a channel of a notification on or off for the caller. */
export const preferenceSet = useCasePluginOf("preferenceSet", {
	description:
		"Turns a channel of a notification on or off for the caller, of the notifications that may be chosen.",
	requires: {
		actions: ["findByChoice", "create", "update"],
		plugins: ["notificationPreference"],
	},
	compile: (target, { name, notifications, ...settings }) => {
		checkFormulas(target, "notificationPreferences");
		const offered = chosenOf({ notifications });
		const choose = (owner: string, notification: string, channel: string) => {
			checkChoice(target.entity, notification, channel);
			return choiceOf(owner, notification, channel);
		};
		const find = (as: string) => ({
			find: "repository.findByChoice",
			args: ["$choice"],
			as,
		});
		const enable = (row: Row, enabled: boolean) => {
			row.change.enabled(enabled);
		};
		return {
			...settings,
			name: (name as string | undefined) ?? `PreferenceSet${target.entityName}`,
			context: Caller,
			blueprint: fields(() => ({
				notification: enumOf(offered),
				channel: enumOf(CHANNELS),
				enabled: BooleanProperty,
			})),
			response: Choice,
			dependencies: { repository: target.repository },
			steps: [
				{
					run: "choice",
					fn: choose,
					args: ["$context.userId", "$input.notification", "$input.channel"],
					as: "choice",
				},
				find("known"),
				{
					build: target.entity,
					values: {
						...tenantOf(target),
						owner: "$context.userId",
						notification: "$input.notification",
						channel: "$input.channel",
						enabled: "$input.enabled",
						choice: "$choice",
					},
					as: "made",
					when: { not: { exists: "$known" } },
				},
				{
					// Two first calls at once: the choice is unique, so one makes it.
					try: [
						{
							create: "repository",
							value: "$made",
							when: { not: { exists: "$known" } },
						},
					],
					catch: [{ on: ["RepositoryUniqueViolation"], steps: [] }],
				},
				find("row"),
				{ run: "enable", fn: enable, args: ["$row", "$input.enabled"] },
				{ update: "repository", value: "$row" },
				{
					return: {
						notification: "$row.notification",
						channel: "$row.channel",
						enabled: "$row.enabled",
					},
				},
			],
		} as never;
	},
});
