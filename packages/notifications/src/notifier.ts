import {
	type AnyBlueprint,
	type AnyRepository,
	blueprintBuilderOf,
	blueprintOf,
	enumOf,
	Integer,
	JsonProperty,
	type OptionalProperty,
	optionalOf,
	propertyOf,
	type StepsUseCaseConstructor,
	StringProperty,
	UseCaseEntityNotFound,
	useCaseOf,
} from "@afora/core";
import {
	CurrentDelivery,
	DeliveryRejected,
	declareAs,
	formulasOf,
	type JobSettings,
	jobOf,
} from "@afora/core/experimental";
import { Type } from "typebox";
import { CHANNELS, type ChannelName } from "./channels";
import { InvalidNotification, InvalidNotificationData } from "./exceptions";
import { targetWith } from "./guard";
import type { Notification } from "./notification";
import { offerPreferences } from "./preference-use-cases";
import { contentOf, type NotificationData, storedOf } from "./render";
import { type Chosen, enabledChannelsOf } from "./resolve";
import {
	type Channels,
	NotificationChannels,
	Recipients,
	type RecipientsService,
} from "./services";

/** The most receivers of one call. */
export const MAX_RECEIVERS = 1000;
/** The receivers whose preferences are read at once. */
const BATCH = 100;

const Subject = Type.String({ minLength: 1 });

/** Who receives: a subject, or 1 to 1000 of them. */
const Receivers = propertyOf({
	name: "receivers",
	schema: Type.Union([
		Subject,
		Type.Array(Subject, { minItems: 1, maxItems: MAX_RECEIVERS }),
	]),
});

/** The value of the key of a tenant. */
const Tenant = propertyOf({
	name: "tenant",
	schema: Type.Union([Type.String({ minLength: 1 }), Type.Integer()]),
});

const fields = blueprintBuilderOf();

const Counted = blueprintOf(() => ({
	/** The deliveries stored by this call. */
	queued: Integer,
	/** The channels left out for a receiver with no address there. */
	skipped: Integer,
}));

/** The use case a notification is sent with, as a dependency of another. */
export type NotifyUseCase<Blueprint extends AnyBlueprint> =
	StepsUseCaseConstructor<
		{
			readonly to: typeof Receivers;
			readonly data: Blueprint;
			readonly key: OptionalProperty<typeof StringProperty>;
		},
		(typeof Counted)["properties"],
		Record<never, never>
	>;

/** What {@link notifierOf} takes besides the notification. */
export interface NotifierOptions {
	/** A repository of `notificationPreferences`, with `findMany`; without one, the defaults hold. */
	readonly preferences?: AnyRepository;
	/**
	 * A repository of `inbox`, with `findByDelivery` and `create`: the channel
	 * `inApp` is then the box, written by a job of its own that runs as an
	 * operation of a command, whose events the live queries of the box follow.
	 */
	readonly inbox?: AnyRepository;
	/**
	 * The context key of the tenant, when no repository here has a `scope` to
	 * say it: it is part of the key of each delivery, and given to the job.
	 */
	readonly tenant?: string;
}

/** What sends one notification; see {@link notifierOf}. */
export interface Notifier<
	Blueprint extends AnyBlueprint = AnyBlueprint,
	Name extends string = string,
> {
	/** `dependencies: { notify: notifier.Send }`, then `notify({ to, data, key })`. */
	readonly Send: NotifyUseCase<Blueprint>;
	/**
	 * Every use case, by name, for the `useCases` of the application.
	 * `Box<Name>` is there with an `inbox`, for the operation of a command.
	 */
	readonly useCases: Readonly<Record<string, never>> & {
		readonly [Key in `Box${Capitalize<Name>}`]: never;
	};
	/**
	 * The `jobs` of the application that deliver it. With an `inbox`, `runs.inbox`
	 * names the operation of the command that holds `useCases.Box<Name>`.
	 */
	jobs(runs?: {
		readonly inbox?: string;
	}): Readonly<Record<string, JobSettings>>;
}

interface Preferences {
	findMany(query: {
		where: { owner: { in: readonly string[] }; notification: string };
		limit: number;
	}): Promise<readonly (Chosen & { readonly owner: string })[]>;
}

interface SendDependencies {
	readonly deliveries: {
		enqueue(
			input: unknown,
			options: { readonly key: string },
		): Promise<{ readonly stored: boolean }>;
	};
	readonly box?: SendDependencies["deliveries"];
	readonly preferences?: Preferences;
	readonly recipients?: RecipientsService;
}

interface BoxDependencies {
	readonly delivery: { readonly id: string } | undefined;
	readonly inbox: {
		findByDelivery(id: string): Promise<unknown>;
		create(row: object): Promise<unknown>;
	};
}

interface DeliverDependencies {
	readonly delivery: { readonly id: string } | undefined;
	readonly channels: Channels;
	readonly recipients?: RecipientsService;
}

/**
 * Holds `notice` to the list of the preferences of `entity`, where one that
 * can be turned off has to be, and says it reads them.
 */
function offered(
	entity: object,
	notice: {
		readonly name: string;
		readonly mutable: boolean;
		readonly channels: readonly string[];
	},
	fail: (reason: string) => never,
): void {
	const listed = formulasOf(entity as never).find(
		(formula) => formula.name === "notificationPreferences",
	)?.options?.notifications as readonly string[] | undefined;
	if (notice.mutable && listed && !listed.includes(notice.name)) {
		fail(
			`The preferences do not list "${notice.name}": add it to the option "notifications" of notificationPreferences, or the receiver cannot turn it off.`,
		);
	}
	offerPreferences(entity, notice);
}

/** Whether a channel reaches its receiver at an address: all but the box. */
const isAddressed = (channel: ChannelName): boolean => channel !== "inApp";

/** What `render` gives, whose failure no other attempt would undo. */
function rendered<Value>(render: () => Value): Value {
	try {
		return render();
	} catch (error) {
		if (!(error instanceof InvalidNotificationData)) throw error;
		throw new DeliveryRejected({
			source: error.source,
			details: { reason: error.message },
		});
	}
}

/**
 * What sends `notification`. `Send` is a dependency of a use case: it reads
 * the preferences of each receiver and stores, in the transaction of the
 * call, one job for each person and channel, so that a call that rolls back
 * tells nobody and a channel that fails is tried again alone. The
 * application registers `useCases` and `jobs()`, and gives the services
 * `notificationChannels` and `recipients`.
 */
export function notifierOf<Name extends string, Blueprint extends AnyBlueprint>(
	notification: Notification<Name, Blueprint>,
	options: NotifierOptions = {},
): Notifier<Blueprint, Name> {
	const { name } = notification;
	const fail = (reason: string): never => {
		throw new InvalidNotification({
			source: "notifierOf",
			details: { reason },
		});
	};
	const { preferences } = options;
	const chosen =
		preferences &&
		targetWith(preferences, "notificationPreference", ["findMany"], fail);
	const inbox = notification.channels.includes("inApp")
		? options.inbox
		: undefined;
	if (chosen) offered(chosen.entity, notification, fail);
	if (notification.channels.includes("inApp") && !inbox) {
		fail(
			`"${name}" has the channel inApp: give notifierOf the "inbox" repository.`,
		);
	}
	const box =
		inbox && targetWith(inbox, "inboxItem", ["findByDelivery", "create"], fail);
	const asked = box?.fields.find(
		(field) =>
			!field.identity &&
			field.plugin !== "inboxItem" &&
			!field.optional &&
			field.key !== box.scope?.key,
	);
	if (asked) {
		fail(
			`The key "${asked.key}" of ${box?.entityName} is required, and a notification gives no value for it: make it optional.`,
		);
	}
	const tenants = new Set(
		[options.tenant, chosen?.scope?.context, box?.scope?.context].filter(
			(key): key is string => key !== undefined,
		),
	);
	if (tenants.size > 1) {
		fail(
			`The tenant of "${name}" is told by two context keys (${[...tenants].join(", ")}): give one.`,
		);
	}
	const [tenant] = tenants;
	const context =
		tenant === undefined
			? {}
			: { context: blueprintOf(() => ({ [tenant]: Tenant })) };
	/** A job takes its context from a key that is always there. */
	const tenantInput: Record<string, typeof Tenant> =
		tenant === undefined ? {} : { tenant: Tenant };
	const title = `${name[0]?.toUpperCase()}${name.slice(1)}`;
	const addressed = notification.channels.some(isAddressed);
	const deliverJob = `${name}Delivery`;

	const tenantIn = (from: unknown): string | number | undefined =>
		tenant === undefined
			? undefined
			: (from as Record<string, string | number>)[tenant];

	/** Only the job of the engine runs a delivery: to another call there is none. */
	const attempt = (delivery: DeliverDependencies["delivery"], at: string) => {
		if (delivery !== undefined) return delivery;
		throw new UseCaseEntityNotFound({ source: at });
	};

	const deliverName = `Deliver${title}`;
	class Deliver extends useCaseOf({
		name: deliverName,
		blueprint: blueprintOf(() => ({
			receiver: StringProperty,
			channel: enumOf(CHANNELS),
			data: JsonProperty,
			...tenantInput,
		})),
		response: fields(() => ({})),
		dependencies: {
			delivery: CurrentDelivery,
			channels: NotificationChannels,
			...(addressed ? { recipients: Recipients } : {}),
		},
		...context,
	} as never) {
		async execute() {
			const dependencies = this.dependencies as unknown as DeliverDependencies;
			const { id } = attempt(dependencies.delivery, deliverName);
			const { receiver, channel, data } = this.input as {
				readonly receiver: string;
				readonly channel: ChannelName;
				readonly data: NotificationData;
			};
			const address = isAddressed(channel)
				? await dependencies.recipients?.addressOf(receiver, channel)
				: receiver;
			if (address === undefined) return {};
			const through = dependencies.channels[channel];
			if (through === undefined) {
				// Worth another attempt: a deploy may bring it.
				fail(`No channel "${channel}" in notificationChannels.`);
			}
			await through?.send({
				id,
				notification: name,
				receiver,
				address,
				content: rendered(() =>
					contentOf(notification, channel, data),
				) as never,
			});
			return {};
		}
	}

	const boxJob = `${name}Inbox`;
	const boxName = `Box${title}`;
	const Box =
		box === undefined
			? undefined
			: class Box extends useCaseOf({
					name: boxName,
					blueprint: blueprintOf(() => ({
						receiver: StringProperty,
						data: JsonProperty,
						...tenantInput,
					})),
					response: fields(() => ({})),
					dependencies: { delivery: CurrentDelivery, inbox },
					...context,
				} as never) {
					async execute() {
						const dependencies = this
							.dependencies as unknown as BoxDependencies;
						const { id } = attempt(dependencies.delivery, boxName);
						const { receiver, data } = this.input as {
							readonly receiver: string;
							readonly data: NotificationData;
						};
						const rows = dependencies.inbox;
						if (await rows.findByDelivery(id)) return {};
						const content = rendered(() =>
							contentOf(notification, "inApp", data),
						);
						const own = tenantIn(
							(this as { readonly context?: unknown }).context,
						);
						await rows.create(
							new (box.entity as unknown as new (value: object) => object)({
								...(box.scope === undefined ? {} : { [box.scope.key]: own }),
								...content,
								owner: receiver,
								notification: name,
								unread: true,
								archived: false,
								delivery: id,
							}),
						);
						return {};
					}
				};

	const sendName = `Notify${title}`;
	class Send extends useCaseOf({
		name: sendName,
		blueprint: blueprintOf(() => ({
			to: Receivers,
			data: notification.blueprint,
			key: optionalOf(StringProperty.with({ min: 1, max: 200 })),
		})),
		response: Counted,
		dependencies: {
			deliveries: jobOf(deliverJob, Deliver as never),
			...(Box ? { box: jobOf(boxJob, Box as never) } : {}),
			...(preferences ? { preferences } : {}),
			...(addressed ? { recipients: Recipients } : {}),
		},
		...context,
	} as never) {
		async execute() {
			const dependencies = this.dependencies as unknown as SendDependencies;
			const { to, data, key } = this.input as {
				readonly to: string | readonly string[];
				readonly data: unknown;
				readonly key?: string;
			};
			const subjects = [...new Set(typeof to === "string" ? [to] : to)];
			const stored = storedOf(notification, data);
			// What cannot be rendered fails the call, not a delivery later.
			for (const channel of notification.channels) {
				contentOf(notification, channel, stored);
			}
			const own = tenantIn((this as { readonly context?: unknown }).context);
			const event = key ?? crypto.randomUUID();
			const answer = { queued: 0, skipped: 0 };
			for (let from = 0; from < subjects.length; from += BATCH) {
				const batch = subjects.slice(from, from + BATCH);
				const choices =
					(await dependencies.preferences?.findMany({
						where: { owner: { in: batch }, notification: name },
						limit: batch.length * CHANNELS.length,
					})) ?? [];
				for (const receiver of batch) {
					const enabled = enabledChannelsOf(
						notification,
						choices.filter(({ owner }) => owner === receiver),
					);
					for (const channel of enabled) {
						if (
							isAddressed(channel) &&
							(await dependencies.recipients?.addressOf(receiver, channel)) ===
								undefined
						) {
							answer.skipped++;
							continue;
						}
						const boxed = channel === "inApp" ? dependencies.box : undefined;
						const receipt = await (boxed ?? dependencies.deliveries).enqueue(
							{
								receiver,
								...(boxed ? {} : { channel }),
								data: stored,
								...(own === undefined ? {} : { tenant: own }),
							},
							{
								key: JSON.stringify([
									own ?? null,
									name,
									event,
									receiver,
									channel,
								]),
							},
						);
						if (receipt.stored) answer.queued++;
					}
				}
			}
			return answer;
		}
	}

	return Object.freeze({
		Send: Send as unknown as NotifyUseCase<Blueprint>,
		useCases: Object.freeze({
			[sendName]: Send,
			[deliverName]: Deliver,
			...(Box ? { [boxName]: Box } : {}),
		}) as unknown as Notifier<Blueprint, Name>["useCases"],
		jobs: (runs: { readonly inbox?: string } = {}) => {
			if (Box !== undefined && runs.inbox === undefined) {
				fail(
					`Give jobs({ inbox: "<Command>.<operation>" }): the operation of a command that holds "${boxName}", so that its events reach the live queries of the box.`,
				);
			}
			const given =
				tenant === undefined ? {} : { context: { [tenant]: "$input.tenant" } };
			// Read back by a tool: only what a string can write is told.
			const written = Object.values(notification.templates).every((entry) =>
				Object.values(entry as object).every(
					(template) => typeof template === "string",
				),
			);
			if (written) {
				const declare = (UseCase: object, value: object) =>
					declareAs(UseCase, { kind: "notification", name, value });
				declare(Send, {
					role: "send",
					channels: notification.templates,
					mutable: notification.mutable,
					defaults: notification.defaults,
					// What a scope says is not declared: it is read from the repositories.
					...(options.tenant === undefined ? {} : { tenant: options.tenant }),
				});
				declare(Deliver, { role: "deliver" });
				if (Box) declare(Box, { role: "box" });
			}

			return Object.freeze({
				[deliverJob]: { run: Deliver, ...given } as unknown as JobSettings,
				...(Box === undefined
					? {}
					: {
							[boxJob]: {
								run: runs.inbox,
								...given,
							} as unknown as JobSettings,
						}),
			});
		},
	});
}
