import { Type } from "typebox";
import { isStale } from "../../core/delivery/write";
import { isEncryptedKey } from "../../core/entity/encrypted";
import type { PublishedEvent } from "../../core/event-policy/types/event-policy.interface";
import { Exception } from "../../core/exception/exception";
import { propertyOf } from "../../core/property/property";
import { InvalidRepositoryQuery } from "../../core/repository/exceptions";
import { inspectRepository } from "../../core/repository/state";
import { blueprintOf } from "../blueprint";
import { entityOf } from "../entity";
import { Url } from "../properties/contact";
import { InvalidWebhookPublisher } from "./exceptions";
import { withRegistry } from "./registry";
import { matchesTopic } from "./topic";
import type {
	WebhookEndpointSettings,
	WebhookEndpoints,
	WebhookEndpointsOptions,
	WebhookTarget,
} from "./types/webhooks.interface";

/**
 * A URL with no `user:password@`, as the parser reads one of `https:` or
 * `http:`: any slashes of either kind before the host, and the tabs and
 * newlines it drops.
 */
const NO_CREDENTIALS = "^(?![^:]*:(?:[\\t\\n\\r]*[/\\\\])*[^/\\\\?#]*@)";

const PublicEndpoint = Url.with({
	protocols: ["https:"],
	hosts: "public",
	pattern: NO_CREDENTIALS,
});
const AnyEndpoint = Url.with({
	protocols: ["https:", "http:"],
	pattern: NO_CREDENTIALS,
});

/** A new secret of the form Standard Webhooks gives: 32 random bytes of Web Crypto. */
function newWebhookSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return `whsec_${btoa(String.fromCharCode(...bytes))}`;
}

const EndpointSecret = propertyOf({
	name: "webhookSecret",
	schema: Type.String({ pattern: "^whsec_[A-Za-z0-9+/]{32,88}={0,2}$" }),
	default: `whsec_${"A".repeat(43)}=`,
	sensitive: true,
});

const fieldsOf = (allowPrivate: boolean) =>
	blueprintOf((ctx) => ({
		url: allowPrivate ? AnyEndpoint : PublicEndpoint,
		/** The topics it takes, as those of `webhookPublisher`: `orders/*`. */
		topics: ctx.listOf(ctx.text, { minItems: 1, maxItems: 100 }),
		active: ctx.boolean,
		/** What its requests are signed with. Generated, unless given. */
		secret: EndpointSecret,
		/** The deliveries given up on since the last that was taken. */
		failures: ctx.integer.with({ min: 0 }),
	}));

const TenantFields = blueprintOf((ctx) => ({
	/** Whom it belongs to: the key for the `scope` of a repository. */
	tenant: ctx.text,
}));

const settings = {
	name: "WebhookEndpoint",
	versioned: true,
	change: ["url", "topics", "active", "secret", "failures"],
	derive: {
		active: () => true,
		secret: newWebhookSecret,
		failures: () => 0,
	},
} as const;

const plainEndpointOf = (allowPrivate: boolean) =>
	entityOf(fieldsOf(allowPrivate), settings);
const tenantEndpointOf = (allowPrivate: boolean) =>
	entityOf(fieldsOf(allowPrivate).join(TenantFields), settings);

/**
 * The class of `WebhookEndpoint` with other settings:
 * `class Endpoint extends webhookEndpointOf({ tenant: true }) {}` has the
 * required key `tenant`, for a repository with
 * `scope: { key: "tenant", context: "shopId" }`.
 */
export function webhookEndpointOf(
	options: WebhookEndpointSettings & { readonly tenant: true },
): ReturnType<typeof tenantEndpointOf>;
export function webhookEndpointOf(
	options?: WebhookEndpointSettings & { readonly tenant?: false },
): ReturnType<typeof plainEndpointOf>;
export function webhookEndpointOf({
	tenant = false,
	allowPrivate = false,
}: WebhookEndpointSettings = {}): unknown {
	return tenant
		? tenantEndpointOf(allowPrivate)
		: plainEndpointOf(allowPrivate);
}

/**
 * Where the webhooks of an application go, when its users say so: a URL, the
 * topics it takes and the secret its requests are signed with. A URL that is
 * not `https:`, not public or that holds a user or a password is refused at
 * `url`. The secret is generated and
 * masked like any sensitive key: give it to its owner once, when the endpoint
 * is made.
 */
export class WebhookEndpoint extends webhookEndpointOf() {}

/** A stored endpoint, as it is read here. */
interface EndpointRow {
	readonly id: string;
	readonly url: string;
	readonly topics: readonly string[];
	readonly active: boolean;
	readonly secret: string;
	readonly failures: number;
	readonly tenant?: string;
	readonly change: {
		active(value: boolean): unknown;
		failures(value: number): unknown;
	};
}

interface EndpointRepository {
	findById(id: string): Promise<EndpointRow | undefined>;
	findMany(query: object): Promise<readonly EndpointRow[]>;
	update(row: EndpointRow): Promise<unknown>;
}

const SOURCE = "webhookEndpointsOf";
const ACTIONS = ["findById", "findMany", "update"];
/** How many endpoints a read takes. */
const BATCH = 100;
/** How many times a count is written when others write the endpoint too. */
const TRIES = 5;

/** Why `repository` cannot give endpoints, or `undefined`. */
function problemOf(
	repository: object,
	{ tenant, disableAfter }: WebhookEndpointsOptions,
): string | undefined {
	const info = inspectRepository(repository);
	const properties = info?.entity.blueprint.properties ?? {};
	if (
		info === undefined ||
		!Object.keys(fieldsOf(false).properties).every((key) =>
			Object.hasOwn(properties, key),
		) ||
		!ACTIONS.every((action) =>
			(info.actions as readonly string[]).includes(action),
		)
	) {
		return `Expected a repository of WebhookEndpoint with the actions ${ACTIONS.join(", ")}.`;
	}
	if (info.scope !== undefined) {
		return "The repository has a scope, and an event is delivered outside of a call: use one of the same entity without it, and say in tenant whose the event is.";
	}
	const encrypted = ["active", "tenant"].find((key) =>
		isEncryptedKey(info.entity, key),
	);
	if (encrypted !== undefined) {
		return `"${encrypted}" of the entity is encrypted, and the store has to match it: take it out of encrypted.`;
	}
	const belongs = Object.hasOwn(properties, "tenant");
	if (belongs && tenant === undefined) {
		return 'These endpoints belong to tenants: say in tenant which key of the event holds its own, such as tenant: "shopId".';
	}
	if (!belongs && tenant !== undefined) {
		return "The entity of these endpoints has no key tenant: make it with webhookEndpointOf({ tenant: true }).";
	}
	if (
		disableAfter !== undefined &&
		(!Number.isInteger(disableAfter) || disableAfter < 1)
	) {
		return "Expected disableAfter to be a whole number, 1 or more.";
	}
	return undefined;
}

/**
 * The `endpoints` of `webhookPublisher` for endpoints kept in a repository of
 * `WebhookEndpoint`: `webhookPublisher({ endpoints: webhookEndpointsOf(Endpoints) })`.
 *
 * An event goes to the active endpoints that take its topic, signed with the
 * secret of each. With `tenant`, only to those of the tenant of the event; one
 * that names no tenant is refused. After `disableAfter` deliveries given up on
 * in a row an endpoint is set inactive; one that is taken starts the count
 * again. Only the deliveries of `outboxEvents` count.
 */
export function webhookEndpointsOf(
	repository: object,
	options: WebhookEndpointsOptions = {},
): WebhookEndpoints {
	const problem = problemOf(repository, options);
	if (problem !== undefined) {
		throw new InvalidWebhookPublisher({
			source: SOURCE,
			details: { reason: problem },
		});
	}
	const endpoints = repository as EndpointRepository;
	const { tenant, disableAfter = 5 } = options;

	/** The tenant of `event`; it has to have one when the endpoints do. */
	const tenantOf = (event: PublishedEvent): string | undefined => {
		if (tenant === undefined) return undefined;
		const data = (event.payload ?? event.entity ?? {}) as Record<
			string,
			unknown
		>;
		const found =
			typeof tenant === "function"
				? tenant(event)
				: Object.hasOwn(data, tenant)
					? data[tenant]
					: undefined;
		if (typeof found === "string" && found !== "") return found;
		throw new InvalidWebhookPublisher({
			source: SOURCE,
			details: {
				reason: `The event "${event.name}" does not say its tenant${typeof tenant === "string" ? `, in "${tenant}"` : ""}.`,
			},
		});
	};
	const takes = (
		row: EndpointRow,
		topic: string,
		owner: string | undefined,
	): boolean =>
		row.active &&
		row.tenant === owner &&
		row.topics.some((pattern) => matchesTopic(pattern, topic));
	const targetOf = ({ id, url, secret }: EndpointRow): WebhookTarget => ({
		id,
		url,
		secret,
	});

	return withRegistry(
		async (topic, event) => {
			const owner = tenantOf(event);
			const found: WebhookTarget[] = [];
			const read = (range: object, page: object) =>
				endpoints.findMany({
					where: {
						active: true,
						...(owner === undefined ? {} : { tenant: owner }),
						...range,
					},
					orderBy: [{ key: "id" }],
					...page,
				});
			const keep = (rows: readonly EndpointRow[]) => {
				for (const row of rows) {
					if (takes(row, topic, owner)) found.push(targetOf(row));
				}
			};
			// By id, never by offset: one that is turned off between two pages
			// would move the next ones back, and one of them would be left out.
			const page = { limit: BATCH };
			let rows = await read({}, page);
			keep(rows);
			while (rows.length === BATCH) {
				const last = (rows.at(-1) as EndpointRow).id;
				try {
					rows = await read({ id: { gt: last } }, page);
				} catch (error) {
					if (!(error instanceof Exception && error.is(InvalidRepositoryQuery)))
						throw error;
					// A provider that serves no range of the id, such as that of
					// DynamoDB, which reads them all for any page: one read of all.
					found.length = 0;
					keep(await read({}, {}));
					return found;
				}
				keep(rows);
			}
			return found;
		},
		{
			bind: (boundOf) =>
				webhookEndpointsOf(boundOf(repository) ?? repository, options),
			async find(id, topic, event) {
				const owner = tenantOf(event);
				const row = await endpoints.findById(id);
				return row !== undefined && takes(row, topic, owner)
					? targetOf(row)
					: undefined;
			},
			async ended(id, outcome) {
				for (let left = TRIES; left > 0; left--) {
					const row = await endpoints.findById(id);
					if (row === undefined || !row.active) return;
					if (outcome === "done") {
						if (row.failures === 0) return;
						row.change.failures(0);
					} else {
						// At the limit and active: someone turned it on again.
						const failures =
							row.failures >= disableAfter ? 1 : row.failures + 1;
						row.change.failures(failures);
						if (failures >= disableAfter) row.change.active(false);
					}
					try {
						await endpoints.update(row);
						return;
					} catch (error) {
						if (!isStale(error)) throw error;
					}
				}
			},
		},
	);
}
