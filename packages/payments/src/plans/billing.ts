import {
	enumOf,
	type ILogger,
	isService,
	JsonProperty,
	Logger,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { coerceTextValues } from "@afora/core/adapters";
import { PaymentGatewayFailed } from "../exceptions";
import { Payments } from "../index";
import type { PaymentGateway, Subscription } from "../types";
import { type DeclaredPlans, plansOf, refused } from "./declared";
import {
	type BillableRecord,
	isInForce,
	type PlannedRecord,
	statusOf,
} from "./records";
import {
	fields,
	loadTenant,
	metaOf,
	type Options,
	type RunOptions,
	type Target,
	tenantKeyOf,
	type UseCaseCompilation,
} from "./shared";

/** The keys only the gateway fills. */
export const BILLING_KEYS = [
	"customerId",
	"subscriptionId",
	"subscriptionStatus",
	"currentPeriodEnd",
	"cancelAtPeriodEnd",
	"billingIssue",
] as const;

type TenantId = string | number;
type Tenant = PlannedRecord & BillableRecord & { readonly id: TenantId };

interface TenantsRepository {
	findById(id: TenantId): Promise<Tenant | undefined>;
	findBySubscriptionId(id: string): Promise<Tenant | undefined>;
	update(tenant: Tenant): Promise<Tenant>;
}

/** Milliseconds a gateway has to answer: a row and a connection may be held meanwhile. */
const GATEWAY_TIMEOUT = 10_000;

/** Asks the gateway, for no longer than {@link GATEWAY_TIMEOUT}. */
async function ask<Answer>(
	{ dependencies }: RunOptions,
	call: (gateway: PaymentGateway) => Promise<Answer>,
): Promise<Answer> {
	const gateway = dependencies.payments as PaymentGateway;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() =>
				reject(
					new PaymentGatewayFailed({
						source: gateway.name,
						details: {
							gateway: gateway.name,
							detail: `No answer in ${GATEWAY_TIMEOUT / 1000} seconds.`,
						},
					}),
				),
			GATEWAY_TIMEOUT,
		);
	});
	try {
		return await Promise.race([call(gateway), late]);
	} finally {
		clearTimeout(timer);
	}
}
const tenantsOf = ({ dependencies }: RunOptions): TenantsRepository =>
	dependencies.repository as TenantsRepository;

const isNamed = (error: unknown, name: string): boolean =>
	error instanceof Error && error.name === name;

/** The subscription `id` as the gateway has it now; `undefined` only when it answers that there is none. */
async function subscriptionIn(
	run: RunOptions,
	id: string,
): Promise<Subscription | undefined> {
	try {
		return await ask(run, (gateway) => gateway.findSubscription(id));
	} catch (error) {
		if (isNamed(error, "PaymentNotFound")) return undefined;
		throw error;
	}
}

/** Whether the gateway has the subscription `id`, and it gives a plan. */
async function givesPlan(run: RunOptions, id: string): Promise<boolean> {
	const found = await subscriptionIn(run, id);
	return found !== undefined && isInForce(statusOf(found));
}

/** Refuses a tenant whose plan or subscription an update could write around the gateway. */
function checkTenant(target: Target): DeclaredPlans {
	const open = ["plan", ...BILLING_KEYS].filter((key) =>
		target.changeKeys.includes(key),
	);
	if (open.length > 0) {
		target.unavailable(
			`${open.map((key) => `"${key}"`).join(", ")} must not be in the change of the entity: only the gateway says them`,
		);
	}
	if (!target.fields.some(({ key, identity }) => identity && key === "version"))
		target.unavailable(
			'the entity must be "versioned": without it, an update that read the tenant before an event would write its old plan back',
		);
	return plansOf(target.entity, (reason) => target.unavailable(reason));
}

/** The names of the plans that are sold, as an input takes them. */
function soldOf(target: Target, { plans }: DeclaredPlans) {
	const sold = Object.keys(plans).filter(
		(name) => plans[name]?.price !== undefined,
	);
	if (sold.length === 0) {
		target.unavailable("no plan has a price, so there is none to subscribe to");
	}
	return enumOf(sold as [string, ...string[]], { name: "plan" });
}

/** What the use cases of who manages the billing share: the tenant is the one of the access. */
function billing(target: Target, options: Options, verb: string) {
	const { payments, returnUrl, cancelUrl, ...rest } = options;
	const declared = checkTenant(target);
	const key = tenantKeyOf(target, rest);
	return {
		declared,
		urls: { returnUrl, cancelUrl } as {
			readonly returnUrl: string;
			readonly cancelUrl?: string;
		},
		load: (lock: boolean) => loadTenant("repository", `$context.${key}`, lock),
		base: {
			...metaOf(target, rest, verb),
			context: fields(() => ({ [key]: target.field("id").field })),
			dependencies: {
				repository: target.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
		},
	};
}

/** Refuses an application that does not say where the payer returns: an input never does. */
function checkReturn(target: Target, { returnUrl }: Options): void {
	if (typeof returnUrl !== "string" || returnUrl === "") {
		target.unavailable(
			"the option returnUrl must say where the payer returns to",
		);
	}
}

const Redirect = fields(() => ({ redirectUrl: StringProperty }));

/** Opens the page where a tenant starts a subscription. */
export const subscribe = useCasePluginOf("subscribe", {
	description:
		"Opens the page of the gateway where the tenant subscribes to a plan. The plan starts when the gateway says the subscription did.",
	requires: { actions: ["findById"], plugins: ["planned", "billable"] },
	compile: (target, options) => {
		checkReturn(target, options);
		const { base, declared, load, urls } = billing(
			target,
			options,
			"Subscribe",
		);
		const open = async (
			tenant: Tenant,
			plan: string,
			run: RunOptions,
		): Promise<string> => {
			const { customerId: customer, subscriptionId } = tenant;
			if (
				tenant.isSubscribed &&
				subscriptionId !== undefined &&
				(await givesPlan(run, subscriptionId))
			) {
				refused(
					"subscribe",
					"There is a subscription already: change its plan.",
				);
			}
			const checkout = async (known: { readonly customer?: string }) =>
				(
					await ask(run, (gateway) =>
						gateway.subscriptionCheckout({
							plan: String(declared.plans[plan]?.price),
							reference: String(tenant.id),
							returnUrl: urls.returnUrl,
							...(urls.cancelUrl === undefined
								? {}
								: { cancelUrl: urls.cancelUrl }),
							...known,
						}),
					)
				).redirectUrl;
			if (customer === undefined) return checkout({});
			try {
				return await checkout({ customer });
			} catch (error) {
				// Of another account of the gateway: this one makes its own.
				if (!isNamed(error, "PaymentCustomerNotFound")) throw error;
				return checkout({});
			}
		};
		return {
			...base,
			blueprint: fields(() => ({ plan: soldOf(target, declared) })),
			response: Redirect,
			steps: [
				...load(false),
				{ run: "open", fn: open, args: ["$tenant", "$input.plan"], as: "url" },
				{ return: { redirectUrl: "$url" } },
			],
		} as UseCaseCompilation;
	},
});

/** Opens the page where a tenant sees its bills, its card, and cancels. */
export const manageBilling = useCasePluginOf("manageBilling", {
	description:
		"Opens the page of the gateway where the tenant sees its bills, changes its card or cancels.",
	requires: { actions: ["findById"], plugins: ["planned", "billable"] },
	compile: (target, options) => {
		checkReturn(target, options);
		const { base, load, urls } = billing(target, options, "ManageBilling");
		const open = async (tenant: Tenant, run: RunOptions): Promise<string> => {
			const { customerId: customer } = tenant;
			if (customer === undefined) {
				return refused("manageBilling", "There is no subscription yet.");
			}
			return (
				await ask(run, (gateway) =>
					gateway.customerPortal({ customer, returnUrl: urls.returnUrl }),
				)
			).redirectUrl;
		};
		return {
			...base,
			blueprint: fields(() => ({})),
			response: Redirect,
			steps: [
				...load(false),
				{ run: "open", fn: open, args: ["$tenant"], as: "url" },
				{ return: { redirectUrl: "$url" } },
			],
		} as UseCaseCompilation;
	},
});

/** Keeps `subscription`, the one of the tenant, and gives the plan it pays; whether that changed anything. */
function keep(
	tenant: Tenant,
	subscription: Subscription,
	{ plans }: DeclaredPlans,
): boolean {
	const before = JSON.stringify(stateOf(tenant));
	const paid = Object.keys(plans).find(
		(name) => plans[name]?.price === subscription.plan,
	);
	const gives = isInForce(statusOf(subscription));
	tenant.follow(
		subscription,
		gives && paid === undefined
			? `is of the price ${subscription.plan}, which no plan has.`
			: undefined,
	);
	tenant.moveTo(gives ? paid : undefined);
	return JSON.stringify(stateOf(tenant)) !== before;
}

const stateOf = (tenant: Tenant) => [
	tenant.plan,
	...BILLING_KEYS.map((key) => tenant[key]),
];

/** Moves the subscription of a tenant to another plan. */
export const changePlan = useCasePluginOf("changePlan", {
	description:
		"Moves the subscription of the tenant to another plan at the gateway, and gives the plan it says.",
	requires: {
		actions: ["findById", "update"],
		plugins: ["planned", "billable"],
	},
	compile: (target, options) => {
		const { base, declared, load } = billing(target, options, "ChangePlan");
		const change = async (
			tenant: Tenant,
			plan: string,
			run: RunOptions,
		): Promise<string> => {
			const { subscriptionId } = tenant;
			if (!tenant.isSubscribed || subscriptionId === undefined) {
				return refused("changePlan", "There is no subscription to change.");
			}
			// The event of a late renewal may still be on its way.
			const now = await subscriptionIn(run, subscriptionId);
			const status = now && statusOf(now);
			if (status === "past_due") {
				refused("changePlan", "Pay the renewal that is late first.");
			}
			if (!isInForce(status)) {
				refused("changePlan", "There is no subscription to change.");
			}
			const moved = await ask(run, (gateway) =>
				gateway.changeSubscription(
					subscriptionId,
					String(declared.plans[plan]?.price),
				),
			);
			if (keep(tenant, moved, declared)) await tenantsOf(run).update(tenant);
			return tenant.currentPlan;
		};
		return {
			...base,
			blueprint: fields(() => ({ plan: soldOf(target, declared) })),
			response: fields(() => ({ plan: StringProperty })),
			steps: [
				...load(true),
				{
					run: "change",
					fn: change,
					args: ["$tenant", "$input.plan"],
					as: "plan",
				},
				{ return: { plan: "$plan" } },
			],
		} as UseCaseCompilation;
	},
});

/** The texts at a path of a body, where `*` is each item of a list. */
function textsAt(body: unknown, path: string): string[] {
	let values: unknown[] = [body];
	for (const segment of path.split(".")) {
		values = values.flatMap((value) => {
			if (typeof value !== "object" || value === null) return [];
			if (segment === "*") return Array.isArray(value) ? value : [];
			return Object.hasOwn(value, segment)
				? [(value as Record<string, unknown>)[segment]]
				: [];
		});
	}
	return values.filter(
		(value): value is string => typeof value === "string" && value !== "",
	);
}

/**
 * Where a webhook says its subscription: of an invoice of Stripe, now and
 * before, a checkout and a subscription; then the gateway in memory.
 */
const PATHS = [
	"data.object.parent.subscription_details.subscription",
	"data.object.subscription",
	"data.object.id",
	"events.*.subscription.id",
	"events.*.subscriptionId",
];
/** The most subscriptions one webhook settles. */
const MAX_SUBSCRIPTIONS = 100;

/** Says in the log that an event changed nothing, and why, with nothing of what it holds. */
function unmatched({ dependencies }: RunOptions, reason: string): "unmatched" {
	(dependencies.logger as ILogger).warn("billing-event-unmatched", { reason });
	return "unmatched";
}

/** Follows the subscriptions of tenants from the webhook of the gateway. */
export const billingEvent = useCasePluginOf("billingEvent", {
	description:
		"The webhook of the gateway: reads which subscriptions it is about, asks the gateway for each, and gives its tenant the plan that says.",
	requires: {
		actions: ["findById", "findBySubscriptionId", "update"],
		plugins: ["planned", "billable"],
	},
	compile: (target, { webhook = PATHS, payments, ...options }) => {
		const declared = checkTenant(target);
		if (
			!Array.isArray(webhook) ||
			webhook.length === 0 ||
			webhook.some((path) => typeof path !== "string" || path === "")
		) {
			target.unavailable(
				'the option webhook is a list of the paths of the subscription id in the body, as "data.object.id"',
			);
		}
		const paths = webhook as readonly string[];
		const keys = [...new Set(paths.map((path) => path.split(".")[0] ?? ""))];
		const Id = fields(() => ({ id: target.field("id").field }));

		/** The subscriptions the body names, each with its tenant. */
		const read = async (body: unknown, run: RunOptions) => {
			// Of the paths to one text, the first that finds it; of those through a list, all.
			const one = paths
				.filter((path) => !path.includes("*"))
				.map((path) => textsAt(body, path))
				.find((texts) => texts.length > 0);
			const many = paths
				.filter((path) => path.includes("*"))
				.flatMap((path) => textsAt(body, path));
			const ids = [...new Set([...(one ?? []), ...many])];
			if (ids.length > MAX_SUBSCRIPTIONS) {
				refused(
					"billingEvent",
					`A webhook settles ${MAX_SUBSCRIPTIONS} subscriptions.`,
				);
			}
			const found: { subscriptionId: string; tenantId: TenantId }[] = [];
			const others: string[] = [];
			for (const subscriptionId of ids) {
				const owner = await tenantsOf(run).findBySubscriptionId(subscriptionId);
				let tenantId = owner?.id;
				if (tenantId === undefined) {
					// What `subscribe` wrote at the gateway, never what the body says.
					const reference = (await subscriptionIn(run, subscriptionId))
						?.reference;
					// Of another application, or no subscription: nothing to do here.
					if (reference === undefined) continue;
					const id = Id.safeParse(coerceTextValues(Id, { id: reference }));
					if (id.issues) {
						others.push(
							unmatched(run, "The reference is not an id of a tenant."),
						);
						continue;
					}
					tenantId = (id.value as { readonly id: TenantId }).id;
				}
				found.push({ subscriptionId, tenantId });
			}
			// In one order, so that two webhooks never hold a row the other waits for.
			const order = ({ tenantId }: { tenantId: TenantId }) => String(tenantId);
			found.sort((a, b) =>
				order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
			);
			return { found, others };
		};

		/**
		 * Applies a subscription to its tenant, whose row is held. It is read
		 * here, so of two events at once, or of one that comes late, the last
		 * to hold the row still keeps what the gateway says by then.
		 */
		const settle = async (
			tenant: Tenant | undefined,
			subscriptionId: string,
			run: RunOptions,
		): Promise<"changed" | "other" | "none" | "unmatched"> => {
			if (tenant === undefined) {
				return unmatched(run, "There is no tenant with the id it refers to.");
			}
			/** Writes what is wrong with it; the one the tenant has stays. */
			const flagged = async (issue?: string): Promise<"other" | "none"> => {
				const before = tenant.billingIssue;
				if (tenant.flagBilling(subscriptionId, issue).billingIssue === before)
					return "none";
				await tenantsOf(run).update(tenant);
				return "other";
			};
			const isHeld = tenant.subscriptionId === subscriptionId;
			const told = await subscriptionIn(run, subscriptionId);
			if (told === undefined) {
				return isHeld
					? unmatched(run, "The gateway does not have the subscription.")
					: flagged();
			}
			if (!isHeld) {
				// One that never was, or is no more, takes nothing from the one it has.
				if (!isInForce(statusOf(told))) return flagged();
				// The event that ended the one it has may still be on its way.
				if (
					tenant.isSubscribed &&
					tenant.subscriptionId !== undefined &&
					(await givesPlan(run, tenant.subscriptionId))
				) {
					return flagged(
						"is in force beside the one of the tenant: cancel one of the two at the gateway.",
					);
				}
			}
			let isChanged = keep(tenant, told, declared);
			if (!isInForce(statusOf(told))) {
				// Another one that is paid takes the place of the one that ended.
				for (const id of tenant.flaggedSubscriptions) {
					const other = await subscriptionIn(run, id);
					if (other === undefined) {
						tenant.flagBilling(id);
						isChanged = true;
						continue;
					}
					if (!isInForce(statusOf(other))) continue;
					isChanged = keep(tenant, other, declared) || isChanged;
					break;
				}
			}
			if (!isChanged) return "none";
			await tenantsOf(run).update(tenant);
			return "changed";
		};
		return {
			...metaOf(target, options, "BillingEvent"),
			blueprint: fields(() =>
				Object.fromEntries(keys.map((key) => [key, optionalOf(JsonProperty)])),
			),
			response: fields(() => ({ outcomes: listOf(StringProperty) })),
			dependencies: {
				repository: target.repository,
				payments: isService(payments) ? payments : Payments,
				logger: Logger,
			},
			errors: [UseCaseEntityConflict],
			steps: [
				{ run: "read", fn: read, args: ["$input"], as: "read" },
				{
					each: "$read.found",
					item: "one",
					limit: MAX_SUBSCRIPTIONS,
					steps: [
						{
							find: "repository.findById",
							args: ["$one.tenantId"],
							lock: true,
							as: "tenant",
						},
						{
							run: "settle",
							fn: settle,
							args: ["$tenant", "$one.subscriptionId"],
							as: "outcome",
						},
					],
					collect: "$outcome",
					as: "outcomes",
				},
				{
					run: "join",
					fn: (settled: string[], others: string[]) => [...settled, ...others],
					args: ["$outcomes", "$read.others"],
					as: "all",
				},
				{ return: { outcomes: "$all" } },
			],
		} as UseCaseCompilation;
	},
});
