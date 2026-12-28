import {
	BooleanProperty,
	blueprintBuilderOf,
	blueprintOf,
	UseCaseEntityConflict,
	useCasePluginOf,
} from "@afora/core";
import { checkFormulas } from "./guard";
import { pushHostsOf } from "./push-endpoint";
import {
	endpointOf,
	MAX_SUBSCRIPTIONS,
	P256dh,
	PushEndpoint,
	PushSecret,
} from "./push-subscription";

const fields = blueprintBuilderOf();
const Caller = blueprintOf((ctx) => ({ userId: ctx.string({ min: 1 }) }));
/** Nothing of a device is answered back. */
const Done = fields(() => ({ ok: BooleanProperty }));

interface Row {
	readonly owner: string;
	readonly endpoint: string;
	readonly p256dh: string;
	readonly auth: string;
}

interface Devices {
	findByEndpoint(endpoint: string): Promise<Row | undefined>;
	findMany(query: object): Promise<readonly Row[]>;
	create(row: object): Promise<unknown>;
	delete(row: Row): Promise<unknown>;
}

interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

const devicesOf = ({ dependencies }: Run) => dependencies.repository as Devices;

interface Given {
	readonly endpoint: string;
	readonly p256dh: string;
	readonly auth: string;
}

/** Keeps a device of the caller, to send them push messages. */
export const pushSubscribe = useCasePluginOf("pushSubscribe", {
	description:
		"Keeps a device of the caller that takes push messages, at most 20 of them.",
	requires: {
		actions: ["findByEndpoint", "findMany", "create", "delete"],
		plugins: ["pushSubscription"],
	},
	compile: (target, { name, hosts, ...settings }) => {
		checkFormulas(target, "pushSubscriptions");
		const allowed = pushHostsOf(hosts as readonly string[] | undefined);
		// The channel reads the devices of a receiver from a job, by the owner
		// alone: a repository scoped by tenant would have nothing to scope by.
		if (target.scope !== undefined) {
			target.unavailable(
				`${target.entityName} is scoped by "${target.scope.key}", and a device is its owner's in every tenant: give its repository no scope`,
			);
		}
		const sameKeys = (known: Given, given: Given) =>
			known.p256dh === given.p256dh && known.auth === given.auth;
		/** The device to create, or nothing when the caller has it already. */
		const prepare = async (given: Given, owner: string, run: Run) => {
			const devices = devicesOf(run);
			const known = await devices.findByEndpoint(given.endpoint);
			if (known) {
				const same = sameKeys(known, given);
				if (same && known.owner === owner) return undefined;
				// A browser another signs in on keeps its keys: who has only the
				// endpoint does not take the device from its owner.
				if (!same && known.owner !== owner) {
					throw new UseCaseEntityConflict({ source: "pushSubscribe" });
				}
				await devices.delete(known);
			}
			// The newest stay. Two calls at once may both pass this and leave more
			// than the limit: what reaches the devices reads the newest only, and
			// the next subscription removes the rest.
			const held = await devices.findMany({
				where: { owner },
				orderBy: [{ key: "createdAt", direction: "desc" }],
				limit: MAX_SUBSCRIPTIONS * 2,
			});
			for (const row of held.slice(MAX_SUBSCRIPTIONS - 1)) {
				await devices.delete(row);
			}
			const Entity = target.entity as unknown as new (value: object) => object;
			return new Entity({ ...given, owner });
		};
		/** A device another call made at once is the caller's, or has their keys. */
		const confirm = async (given: Given, owner: string, run: Run) => {
			const known = await devicesOf(run).findByEndpoint(given.endpoint);
			if (known && known.owner !== owner && !sameKeys(known, given)) {
				throw new UseCaseEntityConflict({ source: "pushSubscribe" });
			}
			return { ok: true };
		};
		const args = [
			{
				endpoint: "$input.endpoint",
				p256dh: "$input.p256dh",
				auth: "$input.auth",
			},
			"$context.userId",
		];
		return {
			...settings,
			name: (name as string | undefined) ?? `PushSubscribe${target.entityName}`,
			context: Caller,
			blueprint: fields(() => ({
				endpoint: endpointOf(allowed),
				p256dh: P256dh,
				auth: PushSecret,
			})),
			response: Done,
			dependencies: { repository: target.repository },
			steps: [
				{ run: "prepare", fn: prepare, args, as: "made" },
				{
					// Kept by another call made at once. `try` gives the insert a
					// savepoint: in a transaction, Postgres needs it to read after.
					try: [
						{
							create: "repository",
							value: "$made",
							when: { exists: "$made" },
						},
					],
					catch: [{ on: ["RepositoryUniqueViolation"], steps: [] }],
				},
				{ run: "confirm", fn: confirm, args, as: "done" },
				{ return: "$done" },
			],
		} as never;
	},
});

/** Forgets a device of the caller. */
export const pushUnsubscribe = useCasePluginOf("pushUnsubscribe", {
	description: "Forgets a device of the caller that took push messages.",
	requires: {
		actions: ["findByEndpoint", "delete"],
		plugins: ["pushSubscription"],
	},
	compile: (target, { name, ...settings }) => {
		checkFormulas(target, "pushSubscriptions");
		const forget = async (endpoint: string, owner: string, run: Run) => {
			const devices = devicesOf(run);
			const known = await devices.findByEndpoint(endpoint);
			// The same answer whether it was theirs or not there.
			if (known?.owner === owner) await devices.delete(known);
			return { ok: true };
		};
		return {
			...settings,
			name:
				(name as string | undefined) ?? `PushUnsubscribe${target.entityName}`,
			context: Caller,
			blueprint: fields(() => ({ endpoint: PushEndpoint })),
			response: Done,
			dependencies: { repository: target.repository },
			steps: [
				{
					run: "forget",
					fn: forget,
					args: ["$input.endpoint", "$context.userId"],
					as: "done",
				},
				{ return: "$done" },
			],
		} as never;
	},
});
