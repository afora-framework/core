import type { MoneyValue } from "@afora/core";
import {
	InvalidPaymentRequest,
	PaymentCustomerNotFound,
	PaymentDeclined,
	PaymentNotFound,
} from "./exceptions";
import { paymentGatewayOf } from "./gateway";
import { card, pix } from "./methods";
import { brCodeOf, randomAlphanumeric, txidOf } from "./pix";
import type {
	Payment,
	PaymentCapabilities,
	PaymentCapability,
	PaymentEvent,
	PaymentEventType,
	PaymentGateway,
	PaymentIntent,
	PaymentWebhookRequest,
	Refund,
	Subscription,
	SubscriptionCheckoutRequest,
} from "./types";
import {
	base64Of,
	hmacSha256,
	jsonBodyOf,
	requestOf,
	verifiedOrThrow,
} from "./webhook";

/** What {@link memoryGateway} takes. */
export interface MemoryGatewayOptions {
	/** The methods it takes; `card` and `pix` by default. */
	readonly methods?: readonly ("card" | "pix")[];
	/** The capabilities it declares; all by default. */
	readonly capabilities?: readonly PaymentCapability[];
	/** The customers `customerPortal` knows, besides those with a subscription here. */
	readonly customers?: readonly string[];
	/** The secret of its webhooks (`whsec_` and base64), signed as Standard Webhooks. */
	readonly webhookSecret?: string;
	/** Whether a charge is declined; none is by default. */
	decline?(intent: PaymentIntent): boolean;
}

/** What {@link MemoryGateway.webhookOf} takes besides the events. */
export interface MemoryWebhookOptions {
	/** Seconds since the epoch; now by default. */
	readonly timestamp?: number;
	/** The secret to sign with; the gateway's by default. */
	readonly secret?: string;
}

/** What {@link MemoryGateway.raise} changes of a subscription. */
export type MemorySubscriptionChange = Partial<
	Pick<
		Subscription,
		| "status"
		| "plan"
		| "currentPeriodEnd"
		| "cancelAtPeriodEnd"
		| "retriesEnded"
	>
>;

/** The in-memory gateway, with what a test uses to move a payment along. */
export interface MemoryGateway
	extends PaymentGateway<typeof card | typeof pix> {
	/** The payer pays: `paid`, or `authorized` for a card charged with `capture: "manual"`. */
	pay(paymentId: string): Payment;
	/** The payment fails. */
	fail(paymentId: string): Payment;
	/**
	 * Someone subscribes on the page of a `subscriptionCheckout`: gives the
	 * subscription, active, with its `reference`, and a new customer when the
	 * request named none. Completed once: again, it gives the same one.
	 */
	completeCheckout(checkoutId: string): Subscription;
	/**
	 * Moves a subscription as the provider would, and gives the event that
	 * tells it, to be signed by `webhookOf([event])`. `subscription.started`
	 * makes it active; `subscription.updated` applies `change`, or renews it
	 * for 30 days without one; `subscription.payment_failed` makes it
	 * `past_due` (one never paid stays `incomplete`);
	 * `subscription.cancelled` cancels it.
	 */
	raise(
		type: Extract<PaymentEventType, `subscription.${string}`>,
		subscriptionId: string,
		change?: MemorySubscriptionChange,
	): PaymentEvent;
	/** The calls that reached its own code, after the checks of `paymentGatewayOf`. */
	calls(): readonly string[];
	/** A webhook request carrying `events`, signed as this gateway signs. */
	webhookOf(
		events: readonly PaymentEvent[],
		options?: MemoryWebhookOptions,
	): Promise<PaymentWebhookRequest>;
}

const DEFAULT_SECRET = `whsec_${btoa("afora-memory-gateway-webhook-key")}`;

/** The period of a subscription here: 30 days. */
const PERIOD = 30 * 24 * 3600 * 1000;

/** An event read back from JSON, the end of its period a date again. */
function revived(event: PaymentEvent): PaymentEvent {
	if (!("subscription" in event)) return event;
	const { currentPeriodEnd, ...subscription } = event.subscription;
	return {
		...event,
		subscription: {
			...subscription,
			...(currentPeriodEnd === undefined
				? {}
				: { currentPeriodEnd: new Date(currentPeriodEnd) }),
		},
	};
}

interface Stored {
	payment: Payment;
	readonly manual: boolean;
}

const zero = (amount: MoneyValue): MoneyValue => ({
	amount: 0,
	currency: amount.currency,
});

/**
 * A payment gateway in memory, for `card` and `pix`, with every capability
 * and no network: what a test gives a use case as
 * `execute({ payments: memoryGateway() })`. `pay(id)` and `fail(id)` move a
 * payment as a payer would, `raise(type, id)` a subscription as the
 * provider would, and `webhookOf(events)` signs a webhook its
 * `verifyWebhook` trusts. Each call gives a new, empty gateway.
 */
export function memoryGateway(
	options: MemoryGatewayOptions = {},
): MemoryGateway {
	const payments = new Map<string, Stored>();
	const subscriptions = new Map<string, Subscription>();
	const checkouts = new Map<
		string,
		{ readonly request: SubscriptionCheckoutRequest; subscription?: string }
	>();
	const customers = new Set(options.customers);
	const calls: string[] = [];
	const secret = options.webhookSecret ?? DEFAULT_SECRET;
	const declared = new Set(
		options.capabilities ?? [
			"capture",
			"refund",
			"subscribe",
			"cancel",
			"findSubscription",
			"subscriptionCheckout",
			"customerPortal",
			"changeSubscription",
			"verifyWebhook",
		],
	);
	const methodNames = options.methods ?? ["card", "pix"];
	const methods = [card, pix].filter((method) =>
		methodNames.includes(method.name),
	);
	let sequence = 0;
	// Ids differ between gateways, as they do between accounts at a provider.
	const instance = randomAlphanumeric(8).toLowerCase();

	const stored = (id: string): Stored => {
		const found = payments.get(id);
		if (found === undefined) {
			throw new PaymentNotFound({
				source: "memory",
				details: { gateway: "memory", id },
			});
		}
		return found;
	};
	const subscribed = (id: string): Subscription => {
		const found = subscriptions.get(id);
		if (found === undefined) {
			throw new PaymentNotFound({
				source: "memory",
				details: { gateway: "memory", id },
			});
		}
		return found;
	};
	/** A new subscription, paid. */
	const opened = (
		plan: string,
		customer: string,
		reference?: string,
	): Subscription => {
		sequence += 1;
		const subscription: Subscription = {
			id: `sub_memory_${instance}_${sequence}`,
			plan,
			customer,
			status: "active",
			currentPeriodEnd: new Date(Date.now() + PERIOD),
			cancelAtPeriodEnd: false,
			...(reference === undefined ? {} : { reference }),
		};
		subscriptions.set(subscription.id, subscription);
		customers.add(customer);
		return subscription;
	};
	const update = (id: string, change: Partial<Payment>): Payment => {
		const entry = stored(id);
		entry.payment = { ...entry.payment, ...change };
		return entry.payment;
	};

	const all: PaymentCapabilities = {
		async capture(payment, amount) {
			calls.push("capture");
			// The gateway keeps its own limits, whatever reaches it.
			const current = stored(payment.id).payment;
			if (
				current.status !== "authorized" ||
				amount.currency !== current.amount.currency ||
				amount.amount <= 0 ||
				amount.amount > current.amount.amount
			) {
				throw new InvalidPaymentRequest({
					source: "memory",
					details: { reason: "The memory gateway refuses this capture." },
				});
			}
			return update(payment.id, { status: "paid", captured: amount });
		},
		async refund(payment, { amount, id }) {
			calls.push("refund");
			const current = stored(payment.id).payment;
			const refunded = current.refunded.amount + amount.amount;
			// The gateway keeps its own limits, whatever reaches it.
			if (
				amount.currency !== current.captured.currency ||
				amount.amount <= 0 ||
				refunded > current.captured.amount
			) {
				throw new InvalidPaymentRequest({
					source: "memory",
					details: { reason: "The memory gateway refuses this refund." },
				});
			}
			update(payment.id, {
				refunded: { amount: refunded, currency: amount.currency },
				status:
					refunded >= current.captured.amount ? "refunded" : current.status,
			});
			const refund: Refund = {
				id,
				paymentId: payment.id,
				method: payment.method,
				amount,
				status: "succeeded",
			};
			return refund;
		},
		async subscribe(plan, customer) {
			calls.push("subscribe");
			return opened(plan, customer);
		},
		async cancel(subscriptionId) {
			calls.push("cancel");
			const cancelled: Subscription = {
				...subscribed(subscriptionId),
				status: "cancelled",
			};
			subscriptions.set(subscriptionId, cancelled);
			return cancelled;
		},
		async findSubscription(subscriptionId) {
			calls.push("findSubscription");
			return subscribed(subscriptionId);
		},
		async subscriptionCheckout(request) {
			calls.push("subscriptionCheckout");
			sequence += 1;
			const id = `checkout_memory_${instance}_${sequence}`;
			checkouts.set(id, { request });
			return {
				id,
				redirectUrl: `https://pay.memory.example/subscribe/${id}`,
			};
		},
		async customerPortal({ customer }) {
			calls.push("customerPortal");
			if (!customers.has(customer)) {
				throw new PaymentCustomerNotFound({
					source: "memory",
					details: { gateway: "memory", customer },
				});
			}
			return {
				redirectUrl: `https://pay.memory.example/portal/${randomAlphanumeric(32)}`,
				expiresAt: new Date(Date.now() + 5 * 60 * 1000),
			};
		},
		async changeSubscription(subscriptionId, plan) {
			calls.push("changeSubscription");
			const current = subscribed(subscriptionId);
			if (current.status === "cancelled") {
				throw new InvalidPaymentRequest({
					source: "memory",
					details: { reason: "The subscription is cancelled." },
				});
			}
			const changed: Subscription = { ...current, plan };
			subscriptions.set(subscriptionId, changed);
			return changed;
		},
		async verifyWebhook(request) {
			calls.push("verifyWebhook");
			await verifiedOrThrow(
				"memory",
				{ scheme: "standard-webhooks" },
				[secret],
				request,
			);
			const body = jsonBodyOf("memory", request) as { events?: unknown };
			return Array.isArray(body.events)
				? (body.events as PaymentEvent[]).map(revived)
				: [];
		},
	};
	const capabilities: PaymentCapabilities = {};
	for (const name of declared) {
		Object.assign(capabilities, { [name]: all[name as PaymentCapability] });
	}

	const gateway = paymentGatewayOf({
		name: "memory",
		methods,
		capabilities,
		async charge(intent) {
			calls.push("charge");
			if (options.decline?.(intent)) {
				throw new PaymentDeclined({
					source: "memory",
					details: { gateway: "memory", reason: "declined by the test" },
				});
			}
			sequence += 1;
			const amount = intent.amount;
			if (intent.method === "pix") {
				const input = intent.input as {
					txid?: string;
					expiresIn?: number;
					dueDate?: string;
				};
				const txid = input.txid ?? txidOf();
				if (payments.has(txid)) {
					throw new PaymentDeclined({
						source: "memory",
						details: { gateway: "memory", reason: "the txid is taken" },
					});
				}
				payments.set(txid, {
					manual: false,
					payment: {
						id: txid,
						method: "pix",
						status: "pending",
						amount,
						captured: zero(amount),
						refunded: zero(amount),
						...(intent.reference === undefined
							? {}
							: { reference: intent.reference }),
					},
				});
				const expiresAt =
					input.dueDate !== undefined
						? `${input.dueDate}T23:59:59.000Z`
						: new Date(
								Date.now() + (input.expiresIn ?? 3600) * 1000,
							).toISOString();
				return {
					id: txid,
					status: "pending",
					instructions: {
						txid,
						brCode: brCodeOf({
							url: `pix.memory.example/qr/v2/${txid}`,
							amount,
							merchantName: "AFORA MEMORY",
							merchantCity: "SAO PAULO",
						}),
						expiresAt,
					},
				};
			}
			const id = `pay_memory_${instance}_${sequence}`;
			const manual =
				(intent.input as { capture?: string }).capture === "manual";
			payments.set(id, {
				manual,
				payment: {
					id,
					method: "card",
					status: "pending",
					amount,
					captured: zero(amount),
					refunded: zero(amount),
					...(intent.reference === undefined
						? {}
						: { reference: intent.reference }),
				},
			});
			return {
				id,
				status: "pending",
				instructions: {
					redirectUrl: `https://pay.memory.example/checkout/${id}`,
				},
			};
		},
		async find(id) {
			calls.push("find");
			return stored(id).payment;
		},
	});

	const memory: MemoryGateway = {
		...gateway,
		pay(paymentId) {
			const entry = stored(paymentId);
			const { payment } = entry;
			if (payment.method === "pix") {
				const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
				return update(paymentId, {
					status: "paid",
					captured: payment.amount,
					endToEndId: `E00000000${stamp}${randomAlphanumeric(11)}`,
				});
			}
			return entry.manual
				? update(paymentId, { status: "authorized" })
				: update(paymentId, { status: "paid", captured: payment.amount });
		},
		fail: (paymentId) => update(paymentId, { status: "failed" }),
		completeCheckout(checkoutId) {
			const checkout = checkouts.get(checkoutId);
			if (checkout === undefined) {
				throw new PaymentNotFound({
					source: "memory",
					details: { gateway: "memory", id: checkoutId },
				});
			}
			if (checkout.subscription !== undefined) {
				return subscribed(checkout.subscription);
			}
			const { plan, customer, reference } = checkout.request;
			const subscription = opened(
				plan,
				customer ?? `customer_memory_${instance}_${sequence + 1}`,
				reference,
			);
			checkout.subscription = subscription.id;
			return subscription;
		},
		raise(type, subscriptionId, change) {
			const current = subscribed(subscriptionId);
			const moved: MemorySubscriptionChange =
				type === "subscription.started"
					? { status: "active" }
					: type === "subscription.cancelled"
						? { status: "cancelled" }
						: type === "subscription.payment_failed"
							? {
									status:
										current.status === "incomplete" ? "incomplete" : "past_due",
								}
							: change === undefined
								? {
										status: "active",
										currentPeriodEnd: new Date(
											(current.currentPeriodEnd?.getTime() ?? Date.now()) +
												PERIOD,
										),
									}
								: {};
			const { retriesEnded, ...held } = current;
			const next = { ...moved, ...change };
			const subscription: Subscription = {
				...held,
				// It is said of the status it came with.
				...(retriesEnded === undefined || next.status !== undefined
					? {}
					: { retriesEnded }),
				...next,
			};
			subscriptions.set(subscriptionId, subscription);
			sequence += 1;
			const event = {
				id: `evt_memory_${instance}_${sequence}`,
				method: gateway.methods[0] as string,
			};
			return type === "subscription.cancelled"
				? { type, ...event, subscriptionId }
				: { type, ...event, subscription };
		},
		calls: () => [...calls],
		async webhookOf(events, webhook = {}) {
			const body = JSON.stringify({ events });
			const id = `msg_${randomAlphanumeric(16)}`;
			const timestamp = String(
				webhook.timestamp ?? Math.floor(Date.now() / 1000),
			);
			const key = (webhook.secret ?? secret).replace(/^whsec_/, "");
			const signature = await hmacSha256(
				Uint8Array.from(atob(key), (char) => char.charCodeAt(0)),
				`${id}.${timestamp}.${body}`,
			);
			return requestOf(body, {
				"webhook-id": id,
				"webhook-timestamp": timestamp,
				"webhook-signature": `v1,${base64Of(signature)}`,
			});
		},
	};
	return Object.freeze(memory);
}
