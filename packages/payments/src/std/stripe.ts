import { currencyDecimals, type MoneyValue } from "@afora/core";
import { headerValueOf } from "../checks";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCustomerNotFound,
	PaymentDeclined,
	PaymentNotFound,
} from "../exceptions";
import { paymentGatewayOf } from "../gateway";
import { card } from "../methods";
import type {
	Payment,
	PaymentEvent,
	PaymentGateway,
	PaymentStatus,
	Refund,
	Subscription,
} from "../types";
import { checkedWebhook, jsonBodyOf, verifiedOrThrow } from "../webhook";
import {
	call,
	type Fetch,
	failed,
	formOf,
	objectOf,
	withoutTrailingSlashes,
} from "./http";

/** What {@link stripe} takes. */
export interface StripeOptions {
	/** The secret key (`sk_test_...` or `sk_live_...`). */
	readonly secretKey: string;
	/** The signing secrets of the webhook endpoint (`whsec_...`); several allow rotation. */
	readonly webhookSecrets?: string | readonly string[];
	/** Seconds a webhook timestamp may be away from now; 300 by default. */
	readonly tolerance?: number;
	/**
	 * Whether `verifyWebhook` gives the events of connected accounts, each with
	 * its `account`; `false` by default, and they give none. What such an event
	 * holds, its `reference` included, was chosen by that account.
	 */
	readonly connectedAccounts?: boolean;
	/** `https://api.stripe.com` by default. */
	readonly apiBase?: string;
	/** The `fetch` to call; the global one by default. */
	readonly fetch?: Fetch;
}

const NAME = "stripe";

type Json = Record<string, unknown>;

const upper = (currency: unknown): string =>
	String(currency ?? "").toUpperCase();

/**
 * The decimals Stripe writes an amount with, where they differ from ISO
 * 4217 (what `moneyOf` holds): ISK and UGX in a two-decimal form (a
 * multiple of 100), MGA with none, and the three-decimal currencies with a
 * last digit of 0. Every other currency Stripe takes has the ISO decimals.
 */
const STRIPE_DECIMALS: Readonly<Record<string, number>> = Object.freeze({
	BIF: 0,
	CLP: 0,
	DJF: 0,
	GNF: 0,
	JPY: 0,
	KMF: 0,
	KRW: 0,
	MGA: 0,
	PYG: 0,
	RWF: 0,
	VND: 0,
	VUV: 0,
	XAF: 0,
	XOF: 0,
	XPF: 0,
	ISK: 2,
	UGX: 2,
	BHD: 3,
	JOD: 3,
	KWD: 3,
	OMR: 3,
	TND: 3,
});

/** The scale from an ISO amount to Stripe's: Stripe = ISO * 10^shift; `undefined` when Stripe has no known form. */
const shiftOf = (currency: string): number | undefined => {
	const iso = currencyDecimals(currency);
	if (Object.hasOwn(STRIPE_DECIMALS, currency)) {
		return (STRIPE_DECIMALS[currency] as number) - iso;
	}
	return iso === 2 ? 0 : undefined;
};

/**
 * An amount as Stripe takes it, from minor units of ISO 4217.
 *
 * @throws {@link InvalidPaymentRequest} for a currency Stripe writes in no
 * known form, or an amount that has no exact form at Stripe (MGA not a
 * multiple of 100, a three-decimal amount whose last digit is not 0).
 */
const toStripe = (money: MoneyValue): number => {
	const shift = shiftOf(money.currency);
	const refuse = (reason: string): never => {
		throw new InvalidPaymentRequest({ source: NAME, details: { reason } });
	};
	if (shift === undefined) {
		refuse(`The Stripe adapter does not take ${money.currency}.`);
	}
	const factor = 10 ** Math.abs(shift as number);
	if ((shift as number) < 0 && money.amount % factor !== 0) {
		refuse(
			`Stripe takes ${money.currency} in whole units: ${money.amount} minor units have no exact form there.`,
		);
	}
	const amount =
		(shift as number) >= 0 ? money.amount * factor : money.amount / factor;
	if (STRIPE_DECIMALS[money.currency] === 3 && amount % 10 !== 0) {
		refuse(
			`Stripe takes ${money.currency} with a last digit of 0: ${money.amount} has another.`,
		);
	}
	return amount;
};

/** The money of a Stripe object (an amount in Stripe's form, a lower-case code), in minor units of ISO 4217. */
const moneyOf = (amount: unknown, currency: unknown): MoneyValue => {
	const code = upper(currency);
	const given = Number(amount ?? 0);
	const shift = shiftOf(code);
	const factor = 10 ** Math.abs(shift ?? 0);
	if (
		shift === undefined ||
		!Number.isSafeInteger(given) ||
		(shift > 0 && given % factor !== 0)
	) {
		throw new InvalidPaymentResponse({
			source: NAME,
			details: {
				gateway: NAME,
				reason: `Stripe gave an amount of ${code} with no exact form in minor units.`,
			},
		});
	}
	return {
		amount: shift >= 0 ? given / factor : given * factor,
		currency: code,
	};
};

/** The longest `client_reference_id` Stripe takes. */
const MAX_REFERENCE = 200;

const customerNotFound = (customer: string | undefined) =>
	new PaymentCustomerNotFound({
		source: NAME,
		details: { gateway: NAME, customer: customer ?? "" },
	});

/** Milliseconds the read of a subscription while verifying a webhook may take. */
const EVENT_READ_TIMEOUT = 10_000;

/** The id of a field Stripe gives as an id, or as the object when it is expanded. */
const idOf = (value: unknown): string | undefined => {
	const id = typeof value === "string" ? value : objectOf(value).id;
	return typeof id === "string" && id !== "" ? id : undefined;
};

/**
 * A Stripe subscription, normalized. Since the API version 2025-03-31 the
 * period is of each item, and before it of the subscription: both are read.
 * With items of several periods, the one that ends first counts, which is
 * when Stripe cancels a subscription set to be cancelled at the period end.
 */
function subscriptionOf(json: Json): Subscription {
	const id = idOf(json.id);
	if (id === undefined) {
		throw new InvalidPaymentResponse({
			source: NAME,
			details: { gateway: NAME, reason: "A subscription without an id." },
		});
	}
	const { data } = objectOf(json.items);
	const items = Array.isArray(data) ? data.map(objectOf) : [];
	const price = objectOf(items[0]?.price);
	const { status } = json;
	const ends = items
		.map((item) => item.current_period_end)
		.filter((end): end is number => typeof end === "number");
	const end = ends.length > 0 ? Math.min(...ends) : json.current_period_end;
	// A cancellation at the period end is a flag, or the date itself in `cancel_at`.
	const cancelAtPeriodEnd =
		json.cancel_at_period_end === true ||
		(typeof json.cancel_at === "number" &&
			typeof end === "number" &&
			json.cancel_at <= end);
	const { reference } = objectOf(json.metadata);
	return {
		id,
		plan:
			typeof price.id === "string"
				? price.id
				: String(objectOf(json.plan).id ?? ""),
		customer: idOf(json.customer) ?? "",
		status:
			status === "active" || status === "trialing"
				? "active"
				: // One whose first payment never came is over too: neither changes again.
					status === "canceled" || status === "incomplete_expired"
					? "cancelled"
					: status === "past_due" || status === "unpaid"
						? "past_due"
						: "incomplete",
		...(status === "unpaid" ? { retriesEnded: true } : {}),
		...(typeof end === "number"
			? { currentPeriodEnd: new Date(end * 1000) }
			: {}),
		cancelAtPeriodEnd,
		...(typeof reference === "string" && reference !== "" ? { reference } : {}),
	};
}

/**
 * A payment gateway for the `card` method over Stripe's HTTP API, through
 * `fetch` (so it loads on Bun, Node, browsers and Workers). A charge is a
 * Checkout Session, whose `url` is the redirect; its id is the payment id.
 * `capture`, `refund` (through the session's PaymentIntent),
 * `subscribe`/`cancel` (a price and a customer), `findSubscription`,
 * `subscriptionCheckout` (a Checkout Session of a price), `customerPortal`
 * (a billing portal session), `changeSubscription` (its price) and `verifyWebhook` (the
 * `"stripe"` scheme of `@afora/core/adapters`, given `webhookSecrets`).
 *
 * Experimental: see the promotion condition in `docs/payments.md`.
 */
export function stripe(options: StripeOptions): PaymentGateway<typeof card> {
	if (
		typeof options?.secretKey !== "string" ||
		!options.secretKey.startsWith("sk_")
	) {
		throw new InvalidPaymentDeclaration({
			source: NAME,
			details: {
				reason: "stripe needs a secret key (sk_test_... or sk_live_...).",
			},
		});
	}
	const secretKey = headerValueOf(options.secretKey);
	if (secretKey === undefined) {
		throw new InvalidPaymentDeclaration({
			source: NAME,
			details: {
				reason:
					"The secret key of stripe has a line break inside, or another character a header does not take.",
			},
		});
	}
	if (
		options.connectedAccounts !== undefined &&
		typeof options.connectedAccounts !== "boolean"
	) {
		throw new InvalidPaymentDeclaration({
			source: NAME,
			details: { reason: "The connectedAccounts of stripe is a boolean." },
		});
	}
	const accepts = {
		mode: /^[rs]k_(live|test)_/.exec(secretKey)?.[1],
		connectedAccounts: options.connectedAccounts === true,
	};
	const base = withoutTrailingSlashes(
		options.apiBase ?? "https://api.stripe.com",
	);
	const fetcher: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
	const scheme = {
		scheme: "stripe" as const,
		...(options.tolerance === undefined
			? {}
			: { tolerance: options.tolerance }),
	};
	const secrets =
		options.webhookSecrets === undefined
			? []
			: checkedWebhook(NAME, "stripe webhook", scheme, options.webhookSecrets);

	async function request(
		method: "GET" | "POST" | "DELETE",
		path: string,
		fields?: Readonly<Record<string, string | number | undefined>>,
		idempotencyKey?: string,
		extra: {
			/** The connected account to read from. */
			readonly account?: string;
			/** Milliseconds the whole request may take. */
			readonly timeout?: number;
			/** The exception for an object the request names in `param` and Stripe does not have. */
			missing?(param: unknown): Error | undefined;
		} = {},
	): Promise<Json> {
		const headers: Record<string, string> = {
			authorization: `Bearer ${secretKey}`,
		};
		if (fields !== undefined) {
			headers["content-type"] = "application/x-www-form-urlencoded";
		}
		if (idempotencyKey !== undefined)
			headers["idempotency-key"] = idempotencyKey;
		if (extra.account !== undefined) headers["stripe-account"] = extra.account;
		const { status, body } = await call(
			NAME,
			fetcher,
			`${base}${path}`,
			{
				method,
				headers,
				...(fields === undefined ? {} : { body: formOf(fields) }),
			},
			extra.timeout,
		);
		const json = objectOf(body);
		if (status >= 200 && status < 300) return json;
		const error = objectOf(json.error);
		if (status === 404 || error.code === "resource_missing") {
			const named = extra.missing?.(error.param);
			if (named !== undefined) throw named;
			throw new PaymentNotFound({
				source: NAME,
				details: {
					gateway: NAME,
					id: path.split("/").pop()?.split("?")[0] ?? "",
				},
			});
		}
		if (error.type === "card_error") {
			throw new PaymentDeclined({
				source: NAME,
				details: {
					gateway: NAME,
					...(typeof error.message === "string"
						? { reason: error.message }
						: {}),
				},
			});
		}
		return failed(
			NAME,
			status,
			typeof error.message === "string" ? error.message : undefined,
		);
	}

	const sessionPath = (id: string) =>
		`/v1/checkout/sessions/${encodeURIComponent(id)}?expand[]=payment_intent&expand[]=payment_intent.latest_charge`;

	function paymentOf(session: Json): Payment {
		const intent = objectOf(session.payment_intent);
		const charge = objectOf(intent.latest_charge);
		const amount = moneyOf(session.amount_total, session.currency);
		const captured = moneyOf(intent.amount_received ?? 0, session.currency);
		const refunded = moneyOf(charge.amount_refunded ?? 0, session.currency);
		let status: PaymentStatus = "pending";
		if (session.status === "expired" || intent.status === "canceled") {
			status = "cancelled";
		} else if (intent.status === "requires_capture") {
			status = "authorized";
		} else if (
			intent.status === "succeeded" ||
			session.payment_status === "paid"
		) {
			status =
				refunded.amount > 0 && refunded.amount >= captured.amount
					? "refunded"
					: "paid";
		} else if (
			intent.status === "requires_payment_method" &&
			intent.last_payment_error
		) {
			status = "failed";
		}
		if (typeof session.id !== "string") {
			throw new InvalidPaymentResponse({
				source: NAME,
				details: { gateway: NAME, reason: "A Checkout Session without an id." },
			});
		}
		return {
			id: session.id,
			method: "card",
			status,
			amount,
			captured,
			refunded,
			...(typeof session.client_reference_id === "string"
				? { reference: session.client_reference_id }
				: {}),
		};
	}

	async function intentIdOf(paymentId: string): Promise<string> {
		const session = await request("GET", sessionPath(paymentId));
		const intent = session.payment_intent;
		const id = typeof intent === "string" ? intent : objectOf(intent).id;
		if (typeof id !== "string") {
			throw new InvalidPaymentResponse({
				source: NAME,
				details: {
					gateway: NAME,
					reason: "The session has no PaymentIntent yet.",
				},
			});
		}
		return id;
	}

	const subscriptionPath = (id: string) =>
		`/v1/subscriptions/${encodeURIComponent(id)}`;

	/**
	 * The subscription an event names, read from the account the event is of,
	 * within a time limit, as Stripe waits for the answer to its webhook.
	 * `undefined` when the key sees no such subscription (one of the other
	 * mode, say): sending the event again would not change that.
	 */
	const subscriptionOfEvent = async (
		id: string,
		account: string | undefined,
	): Promise<Subscription | undefined> => {
		let subscription: Subscription;
		try {
			subscription = subscriptionOf(
				await request("GET", subscriptionPath(id), undefined, undefined, {
					timeout: EVENT_READ_TIMEOUT,
					...(account === undefined ? {} : { account }),
				}),
			);
		} catch (error) {
			if (error instanceof PaymentNotFound) return undefined;
			throw error;
		}
		if (subscription.id !== id) {
			throw new InvalidPaymentResponse({
				source: NAME,
				details: {
					gateway: NAME,
					reason: "Stripe gave another subscription than the one asked for.",
				},
			});
		}
		return subscription;
	};

	return paymentGatewayOf({
		name: NAME,
		methods: [card],
		async charge(intent) {
			const input = intent.input as {
				returnUrl: string;
				cancelUrl?: string;
				capture?: string;
			};
			const session = await request(
				"POST",
				"/v1/checkout/sessions",
				{
					mode: "payment",
					success_url: input.returnUrl,
					cancel_url: input.cancelUrl,
					client_reference_id: intent.reference,
					"line_items[0][quantity]": 1,
					"line_items[0][price_data][currency]":
						intent.amount.currency.toLowerCase(),
					"line_items[0][price_data][unit_amount]": toStripe(intent.amount),
					"line_items[0][price_data][product_data][name]":
						intent.description ?? intent.reference ?? "Payment",
					"payment_intent_data[capture_method]":
						input.capture === "manual" ? "manual" : "automatic",
					"payment_intent_data[metadata][reference]": intent.reference,
				},
				intent.reference === undefined
					? undefined
					: `charge-${intent.reference}`,
			);
			if (typeof session.id !== "string" || typeof session.url !== "string") {
				throw new InvalidPaymentResponse({
					source: NAME,
					details: {
						gateway: NAME,
						reason: "A Checkout Session without an id or a url.",
					},
				});
			}
			return {
				id: session.id,
				status: "pending",
				instructions: { redirectUrl: session.url },
			};
		},
		async find(id) {
			return paymentOf(await request("GET", sessionPath(id)));
		},
		capabilities: {
			async capture(payment, amount) {
				const amountToCapture = toStripe(amount);
				const intent = await intentIdOf(payment.id);
				const captured = await request(
					"POST",
					`/v1/payment_intents/${encodeURIComponent(intent)}/capture`,
					{ amount_to_capture: amountToCapture },
				);
				return {
					...payment,
					status: captured.status === "succeeded" ? "paid" : payment.status,
					captured: moneyOf(captured.amount_received, captured.currency),
				};
			},
			async refund(payment, { amount, id }): Promise<Refund> {
				const stripeAmount = toStripe(amount);
				const intent = await intentIdOf(payment.id);
				const refund = await request(
					"POST",
					"/v1/refunds",
					{
						payment_intent: intent,
						amount: stripeAmount,
						"metadata[payment]": payment.id,
						"metadata[refund]": id,
					},
					`refund-${id}`,
				);
				return {
					id: String(refund.id),
					paymentId: payment.id,
					method: "card",
					amount: moneyOf(refund.amount, refund.currency),
					status:
						refund.status === "succeeded"
							? "succeeded"
							: refund.status === "failed" || refund.status === "canceled"
								? "failed"
								: "pending",
				};
			},
			async subscribe(plan, customer) {
				return subscriptionOf(
					await request("POST", "/v1/subscriptions", {
						customer,
						"items[0][price]": plan,
					}),
				);
			},
			async cancel(subscriptionId) {
				return subscriptionOf(
					await request(
						"DELETE",
						`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
					),
				);
			},
			async findSubscription(subscriptionId) {
				return subscriptionOf(
					await request("GET", subscriptionPath(subscriptionId)),
				);
			},
			async subscriptionCheckout(checkout) {
				const { plan, customer, reference } = checkout;
				if (reference.length > MAX_REFERENCE) {
					throw new InvalidPaymentRequest({
						source: NAME,
						details: {
							reason: `Stripe takes a reference of up to ${MAX_REFERENCE} characters.`,
						},
					});
				}
				// No idempotency key: an account may subscribe again with the same reference.
				const session = await request(
					"POST",
					"/v1/checkout/sessions",
					{
						mode: "subscription",
						success_url: checkout.returnUrl,
						cancel_url: checkout.cancelUrl,
						client_reference_id: reference,
						customer,
						"line_items[0][price]": plan,
						"line_items[0][quantity]": checkout.quantity ?? 1,
						"subscription_data[metadata][reference]": reference,
					},
					undefined,
					{
						missing: (param) =>
							param === "customer"
								? customerNotFound(customer)
								: String(param).startsWith("line_items")
									? new PaymentNotFound({
											source: NAME,
											details: { gateway: NAME, id: plan },
										})
									: undefined,
					},
				);
				return {
					id: session.id as string,
					redirectUrl: session.url as string,
				};
			},
			async customerPortal({ customer, returnUrl }) {
				const session = await request(
					"POST",
					"/v1/billing_portal/sessions",
					{ customer, return_url: returnUrl },
					undefined,
					// The customer is the only object the request names.
					{ missing: () => customerNotFound(customer) },
				);
				return { redirectUrl: session.url as string };
			},
			async changeSubscription(subscriptionId, plan) {
				const { data } = objectOf(
					(await request("GET", subscriptionPath(subscriptionId))).items,
				);
				const items = Array.isArray(data) ? data : [];
				const item = idOf(items[0]);
				if (item === undefined || items.length !== 1) {
					throw new InvalidPaymentRequest({
						source: NAME,
						details: {
							reason:
								"The subscription has not one price, which is the one to change.",
						},
					});
				}
				return subscriptionOf(
					await request(
						"POST",
						subscriptionPath(subscriptionId),
						{
							"items[0][id]": item,
							"items[0][price]": plan,
							// A change that charges and is not paid is refused, and changes nothing.
							payment_behavior: "error_if_incomplete",
						},
						undefined,
						{
							missing: (param) =>
								String(param).startsWith("items")
									? new PaymentNotFound({
											source: NAME,
											details: { gateway: NAME, id: plan },
										})
									: undefined,
						},
					),
				);
			},
			...(secrets.length === 0
				? {}
				: {
						async verifyWebhook(webhook) {
							await verifiedOrThrow(NAME, scheme, secrets, webhook);
							return eventsOf(
								jsonBodyOf(NAME, webhook),
								accepts,
								subscriptionOfEvent,
							);
						},
					}),
		},
	});
}

/**
 * The normalized events of a Stripe event that is for this application. The
 * signature says that Stripe sent it, not that it counts here: one endpoint
 * can receive the events of both modes and of every connected account.
 */
async function eventsOf(
	body: unknown,
	accepts: {
		/** The mode of the key, when the key says it. */
		readonly mode: string | undefined;
		readonly connectedAccounts: boolean;
	},
	find: FindSubscription,
): Promise<readonly PaymentEvent[]> {
	const event = objectOf(body);
	if (
		accepts.mode !== undefined &&
		typeof event.livemode === "boolean" &&
		event.livemode !== (accepts.mode === "live")
	) {
		return [];
	}
	if (event.account === undefined || event.account === null) {
		return normalized(event, undefined, find);
	}
	const account = idOf(event.account);
	if (!accepts.connectedAccounts || account === undefined) return [];
	const events = await normalized(event, account, find);
	return events.map((each) => ({ ...each, account }));
}

/** Reads the subscription an event names, from the account the event is of. */
type FindSubscription = (
	subscriptionId: string,
	account: string | undefined,
) => Promise<Subscription | undefined>;

/**
 * The normalized events of a Stripe event; one the contract has no type for
 * gives none. A failed invoice names its subscription and does not hold it,
 * so `find` reads that one; when it is not there, there is nothing to tell.
 */
async function normalized(
	event: Json,
	account: string | undefined,
	find: FindSubscription,
): Promise<readonly PaymentEvent[]> {
	const object = objectOf(objectOf(event.data).object);
	const id = String(event.id ?? "");
	const reference =
		typeof object.client_reference_id === "string"
			? { reference: object.client_reference_id }
			: {};
	switch (event.type) {
		case "checkout.session.completed":
		case "checkout.session.async_payment_succeeded":
			if (object.payment_status !== "paid") return [];
			return [
				{
					type: "paid",
					id,
					method: "card",
					paymentId: String(object.id),
					amount: moneyOf(object.amount_total, object.currency),
					...reference,
				},
			];
		case "checkout.session.async_payment_failed":
			return [
				{
					type: "failed",
					id,
					method: "card",
					paymentId: String(object.id),
					amount: moneyOf(object.amount_total, object.currency),
					...reference,
				},
			];
		case "refund.created":
		case "refund.updated": {
			// Only a refund that went through is "refunded": a pending one may
			// still fail, and a failed or canceled one gave nothing back. One
			// refund gives one event: `refund.created` when it is created
			// succeeded, `refund.updated` only when its status turns succeeded.
			if (object.status !== "succeeded") return [];
			if (event.type === "refund.updated") {
				const previous = objectOf(objectOf(event.data).previous_attributes);
				if (previous.status === undefined || previous.status === "succeeded") {
					return [];
				}
			}
			const metadata = objectOf(object.metadata);
			return [
				{
					type: "refunded",
					id,
					method: "card",
					paymentId: String(metadata.payment ?? object.payment_intent ?? ""),
					amount: moneyOf(object.amount, object.currency),
					refundId: String(object.id),
				},
			];
		}
		case "customer.subscription.created": {
			// One created incomplete starts when its first payment goes through.
			const subscription = subscriptionOf(object);
			return subscription.status === "active"
				? [{ type: "subscription.started", id, method: "card", subscription }]
				: [];
		}
		case "customer.subscription.updated":
		case "customer.subscription.paused":
		case "customer.subscription.resumed": {
			const subscription = subscriptionOf(object);
			const previous = objectOf(objectOf(event.data).previous_attributes);
			const started =
				previous.status === "incomplete" && subscription.status === "active";
			return [
				{
					type: started ? "subscription.started" : "subscription.updated",
					id,
					method: "card",
					subscription,
				},
			];
		}
		case "invoice.payment_failed": {
			// Since the API version 2025-03-31 under `parent`, before it at the top.
			const details = objectOf(objectOf(object.parent).subscription_details);
			const subscriptionId =
				idOf(details.subscription) ?? idOf(object.subscription);
			if (subscriptionId === undefined) return [];
			const subscription = await find(subscriptionId, account);
			if (subscription === undefined) return [];
			return [
				{
					type: "subscription.payment_failed",
					id,
					method: "card",
					subscription,
				},
			];
		}
		case "customer.subscription.deleted":
			return [
				{
					type: "subscription.cancelled",
					id,
					method: "card",
					subscriptionId: String(object.id),
				},
			];
		default:
			return [];
	}
}
