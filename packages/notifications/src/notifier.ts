import {
	type AnyBlueprint,
	type AnyRepository,
	blueprintBuilderOf,
	blueprintOf,
	enumOf,
	hasPlugin,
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
	type JobSettings,
	jobOf,
	useCaseTargetOf,
} from "@afora/core/experimental";
import { Type } from "typebox";
import { CHANNELS, type ChannelName } from "./channels";
import { InvalidNotification, InvalidNotificationData } from "./exceptions";
import type { Notification } from "./notification";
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
	 * The context key of the tenant, when no repository here has a `scope` to
	 * say it: it is part of the key of each delivery, and given to the job.
	 */
	readonly tenant?: string;
}

/** What sends one notification; see {@link notifierOf}. */
export interface Notifier<Blueprint extends AnyBlueprint = AnyBlueprint> {
	/** `dependencies: { notify: notifier.Send }`, then `notify({ to, data, key })`. */
	readonly Send: NotifyUseCase<Blueprint>;
	/** Every use case, by name, for the `useCases` of the application. */
	readonly useCases: Readonly<Record<string, never>>;
	/** The `jobs` of the application that deliver it. */
	jobs(): Readonly<Record<string, JobSettings>>;
}

/** The tenant of `repository`, and what it must have. */
function scopeOf(
	repository: AnyRepository,
	plugin: string,
	actions: readonly string[],
	fail: (reason: string) => never,
): string | undefined {
	const target = useCaseTargetOf(repository, "notifierOf");
	if (!hasPlugin(target.entity, plugin)) {
		fail(
			`${target.entityName} is not an entity of the plugin "${plugin}": give it the formula that has it.`,
		);
	}
	const missing = actions.filter((action) => !target.actions.includes(action));
	if (missing.length > 0) {
		fail(
			`The repository of ${target.entityName} needs the actions ${missing.join(", ")}.`,
		);
	}
	return target.scope?.context;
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
	readonly preferences?: Preferences;
	readonly recipients?: RecipientsService;
}

interface DeliverDependencies {
	readonly delivery: { readonly id: string } | undefined;
	readonly channels: Channels;
	readonly recipients?: RecipientsService;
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
): Notifier<Blueprint> {
	const { name } = notification;
	const fail = (reason: string): never => {
		throw new InvalidNotification({
			source: "notifierOf",
			details: { reason },
		});
	};
	const { preferences } = options;
	const tenants = new Set(
		[
			options.tenant,
			preferences &&
				scopeOf(preferences, "notificationPreference", ["findMany"], fail),
		].filter((key): key is string => key !== undefined),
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
			tenant: optionalOf(Tenant),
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
						const receipt = await dependencies.deliveries.enqueue(
							{
								receiver,
								channel,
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
		}) as unknown as Readonly<Record<string, never>>,
		jobs: () =>
			Object.freeze({
				[deliverJob]: {
					run: Deliver,
					...(tenant === undefined
						? {}
						: { context: { [tenant]: "$input.tenant" } }),
				} as unknown as JobSettings,
			}),
	});
}
