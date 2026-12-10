import type { MoneyValue } from "@afora/core";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentResponse,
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
import { jsonBodyOf, verifiedOrThrow } from "../webhook";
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
	/** `https://api.stripe.com` by default. */
	readonly apiBase?: string;
	/** The `fetch` to call; the global one by default. */
	readonly fetch?: Fetch;
}

const NAME = "stripe";

type Json = Record<string, unknown>;

const upper = (currency: unknown): string =>
	String(currency ?? "").toUpperCase();

/** The money of a provider object: an integer of minor units and a lower-case code. */
const moneyOf = (amount: unknown, currency: unknown): MoneyValue => ({
	amount: Number(amount ?? 0),
	currency: upper(currency),
});

/**
 * A payment gateway for the `card` method over Stripe's HTTP API, through
 * `fetch` (so it loads on Bun, Node, browsers and Workers). A charge is a
 * Checkout Session, whose `url` is the redirect; its id is the payment id.
 * `capture`, `refund` (through the session's PaymentIntent),
 * `subscribe`/`cancel` (a price and a customer) and `verifyWebhook` (the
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
	const base = withoutTrailingSlashes(
		options.apiBase ?? "https://api.stripe.com",
	);
	const fetcher: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
	const secrets = [options.webhookSecrets ?? []].flat();

	async function request(
		method: "GET" | "POST" | "DELETE",
		path: string,
		fields?: Readonly<Record<string, string | number | undefined>>,
		idempotencyKey?: string,
	): Promise<Json> {
		const headers: Record<string, string> = {
			authorization: `Bearer ${options.secretKey}`,
		};
		if (fields !== undefined) {
			headers["content-type"] = "application/x-www-form-urlencoded";
		}
		if (idempotencyKey !== undefined)
			headers["idempotency-key"] = idempotencyKey;
		const { status, body } = await call(NAME, fetcher, `${base}${path}`, {
			method,
			headers,
			...(fields === undefined ? {} : { body: formOf(fields) }),
		});
		const json = objectOf(body);
		if (status >= 200 && status < 300) return json;
		const error = objectOf(json.error);
		if (status === 404 || error.code === "resource_missing") {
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

	const subscriptionOf = (json: Json): Subscription => {
		const items = objectOf(json.items).data;
		const first = Array.isArray(items) ? items[0] : undefined;
		const price = objectOf(objectOf(first).price);
		const status = json.status;
		return {
			id: String(json.id),
			plan:
				typeof price.id === "string"
					? price.id
					: String(objectOf(json.plan).id ?? ""),
			customer: String(json.customer ?? ""),
			status:
				status === "active" || status === "trialing"
					? "active"
					: status === "canceled"
						? "cancelled"
						: "incomplete",
		};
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
					"line_items[0][price_data][unit_amount]": intent.amount.amount,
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
				const intent = await intentIdOf(payment.id);
				const captured = await request(
					"POST",
					`/v1/payment_intents/${encodeURIComponent(intent)}/capture`,
					{ amount_to_capture: amount.amount },
				);
				return {
					...payment,
					status: captured.status === "succeeded" ? "paid" : payment.status,
					captured: moneyOf(captured.amount_received, captured.currency),
				};
			},
			async refund(payment, { amount, id }): Promise<Refund> {
				const intent = await intentIdOf(payment.id);
				const refund = await request(
					"POST",
					"/v1/refunds",
					{
						payment_intent: intent,
						amount: amount.amount,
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
			...(secrets.length === 0
				? {}
				: {
						async verifyWebhook(webhook) {
							await verifiedOrThrow(
								NAME,
								{
									scheme: "stripe",
									...(options.tolerance === undefined
										? {}
										: { tolerance: options.tolerance }),
								},
								secrets,
								webhook,
							);
							return eventsOf(jsonBodyOf(NAME, webhook));
						},
					}),
		},
	});
}

/** The normalized events of a Stripe event; one the contract has no type for gives none. */
function eventsOf(body: unknown): readonly PaymentEvent[] {
	const event = objectOf(body);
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
		case "refund.created": {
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
