/**
 * A Stripe API in memory, for the adapter's tests: it answers with bodies
 * in the shape of Stripe's API reference (`tests/fixtures/stripe/*.json`),
 * keeps the sessions, PaymentIntents, refunds and subscriptions it made, and
 * records every request, so a test can check that none was made.
 */
import { createHmac } from "node:crypto";
import type {
	PaymentEvent,
	PaymentWebhookRequest,
	Subscription,
} from "@afora/payments";
import portalSession from "./stripe/billing-portal-session.json";
import checkoutSession from "./stripe/checkout-session.json";
import errorMissing from "./stripe/error-resource-missing.json";
import invoicePaymentFailed from "./stripe/event-invoice-payment-failed.json";
import paymentIntent from "./stripe/payment-intent.json";
import refundTemplate from "./stripe/refund.json";
import subscriptionTemplate from "./stripe/subscription.json";

export const STRIPE_TEST_KEY = "sk_test_fixture";
export const STRIPE_WEBHOOK_SECRET = "whsec_fixture_secret";

type Json = Record<string, unknown>;

const clone = <T>(value: T): T => structuredClone(value);

export interface StripeServer {
	readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
	readonly requests: { method: string; path: string; body: string }[];
	/** The payer completes the session: paid, or authorized under manual capture. */
	settle(sessionId: string): void;
	holds(sessionId: string): boolean;
	/** Someone subscribes on the page of a session of mode "subscription"; gives the id of the subscription. */
	subscribeAt(sessionId: string): string;
	/** Holds `subscription`, a body as Stripe gives it, to be read by its id. */
	keepSubscription(subscription: Json): void;
}

// One sequence for every server, so ids never repeat between two of them.
let sequence = 0;

/** The servers made so far, to settle a payment by its id. */
export const stripeServers: StripeServer[] = [];

/** Settles `sessionId` on the server that holds it. */
export function settleStripe(sessionId: string): void {
	const server = stripeServers.find((each) => each.holds(sessionId));
	if (!server) throw new Error(`no server holds ${sessionId}`);
	server.settle(sessionId);
}

/** Completes the subscription session `sessionId` on the server that holds it. */
export function subscribeStripe(sessionId: string): string {
	const server = stripeServers.find((each) => each.holds(sessionId));
	if (!server) throw new Error(`no server holds ${sessionId}`);
	return server.subscribeAt(sessionId);
}

export function stripeServer(): StripeServer {
	const sessions = new Map<string, Json>();
	const intents = new Map<string, Json>();
	const subscriptions = new Map<string, Json>();
	const requests: StripeServer["requests"] = [];
	const next = (prefix: string) =>
		`${prefix}_fixture${String(++sequence).padStart(6, "0")}`;
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
	const missing = (id: string, param?: string) => {
		const body = clone(errorMissing) as Json;
		Object.assign(body.error as Json, {
			message: `No such object: '${id}'`,
			...(param === undefined ? {} : { param }),
		});
		// Stripe answers 404 for the object of the path, 400 for one of a parameter.
		return json(param === undefined ? 404 : 400, body);
	};
	const expanded = (session: Json): Json => {
		const intent =
			typeof session.payment_intent === "string"
				? intents.get(session.payment_intent)
				: null;
		return { ...session, payment_intent: intent ?? null };
	};

	async function handle(
		input: string,
		init: RequestInit = {},
	): Promise<Response> {
		const url = new URL(input);
		const method = init.method ?? "GET";
		const body = typeof init.body === "string" ? init.body : "";
		requests.push({ method, path: url.pathname, body });
		const headers = new Headers(init.headers);
		if (headers.get("authorization") !== `Bearer ${STRIPE_TEST_KEY}`) {
			return json(401, {
				error: { type: "invalid_request_error", message: "Invalid API Key" },
			});
		}
		const form = new URLSearchParams(body);
		const parts = url.pathname.split("/").filter(Boolean);

		if (method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
			const customer = form.get("customer") ?? "";
			if (customer !== portalSession.customer) {
				return missing(customer, "customer");
			}
			const id = next("bps");
			return json(200, {
				...portalSession,
				id,
				return_url: form.get("return_url"),
				url: `https://billing.stripe.com/p/session/test_${id}`,
			});
		}
		if (
			method === "POST" &&
			url.pathname === "/v1/checkout/sessions" &&
			form.get("mode") === "subscription"
		) {
			const customer = form.get("customer");
			const price = form.get("line_items[0][price]") ?? "";
			if (customer?.endsWith("missing")) return missing(customer, "customer");
			if (price.endsWith("missing")) {
				return missing(price, "line_items[0][price]");
			}
			const id = next("cs_test");
			const session = Object.assign(clone(checkoutSession) as Json, {
				id,
				url: `https://checkout.stripe.com/c/pay/${id}`,
				mode: "subscription",
				client_reference_id: form.get("client_reference_id"),
				customer,
				success_url: form.get("success_url"),
				cancel_url: form.get("cancel_url"),
				subscription: null,
			});
			sessions.set(id, {
				...session,
				price,
				reference: form.get("subscription_data[metadata][reference]"),
			});
			return json(200, session);
		}
		if (method === "POST" && url.pathname === "/v1/checkout/sessions") {
			const id = next("cs_test");
			const session = clone(checkoutSession) as Json;
			Object.assign(session, {
				id,
				url: `https://checkout.stripe.com/c/pay/${id}`,
				amount_total: Number(
					form.get("line_items[0][price_data][unit_amount]"),
				),
				amount_subtotal: Number(
					form.get("line_items[0][price_data][unit_amount]"),
				),
				currency: form.get("line_items[0][price_data][currency]"),
				client_reference_id: form.get("client_reference_id"),
				success_url: form.get("success_url"),
				cancel_url: form.get("cancel_url"),
				metadata: {},
				payment_intent: null,
				status: "open",
				payment_status: "unpaid",
				capture_method: form.get("payment_intent_data[capture_method]"),
			});
			sessions.set(id, session);
			const { capture_method: _, ...answer } = session;
			return json(200, answer);
		}
		if (
			method === "GET" &&
			parts[1] === "checkout" &&
			parts[2] === "sessions" &&
			parts[3]
		) {
			const session = sessions.get(parts[3]);
			return session ? json(200, expanded(session)) : missing(parts[3]);
		}
		if (
			method === "POST" &&
			parts[1] === "payment_intents" &&
			parts[3] === "capture"
		) {
			const intent = intents.get(parts[2] as string);
			if (!intent) return missing(parts[2] as string);
			const amount = Number(form.get("amount_to_capture") ?? intent.amount);
			Object.assign(intent, {
				status: "succeeded",
				amount_received: amount,
				amount_capturable: 0,
			});
			return json(200, intent);
		}
		if (method === "POST" && url.pathname === "/v1/refunds") {
			const intent = intents.get(form.get("payment_intent") ?? "");
			if (!intent) return missing(form.get("payment_intent") ?? "");
			const refund = clone(refundTemplate) as Json;
			const amount = Number(form.get("amount"));
			Object.assign(refund, {
				id: next("re"),
				amount,
				currency: intent.currency,
				payment_intent: intent.id,
				metadata: {
					payment: form.get("metadata[payment]"),
					refund: form.get("metadata[refund]"),
				},
			});
			const charge = intent.latest_charge as Json;
			charge.amount_refunded = Number(charge.amount_refunded ?? 0) + amount;
			charge.refunded = charge.amount_refunded === charge.amount_captured;
			return json(200, refund);
		}
		if (method === "POST" && url.pathname === "/v1/subscriptions") {
			const subscription = clone(subscriptionTemplate) as Json;
			const id = next("sub");
			Object.assign(subscription, {
				id,
				customer: form.get("customer"),
				status: "active",
			});
			const item = ((subscription.items as Json).data as Json[])[0] as Json;
			(item.price as Json).id = form.get("items[0][price]");
			subscriptions.set(id, subscription);
			return json(200, subscription);
		}
		if (method === "GET" && parts[1] === "subscriptions" && parts[2]) {
			const subscription = subscriptions.get(parts[2]);
			return subscription ? json(200, subscription) : missing(parts[2]);
		}
		if (method === "POST" && parts[1] === "subscriptions" && parts[2]) {
			const subscription = subscriptions.get(parts[2]);
			if (!subscription) return missing(parts[2]);
			const price = form.get("items[0][price]") ?? "";
			if (price.endsWith("missing")) return missing(price, "items[0][price]");
			const item = ((subscription.items as Json).data as Json[])[0] as Json;
			if (item.id !== form.get("items[0][id]")) {
				return missing(form.get("items[0][id]") ?? "", "items[0][id]");
			}
			(item.price as Json).id = price;
			return json(200, subscription);
		}
		if (method === "DELETE" && parts[1] === "subscriptions" && parts[2]) {
			const subscription = subscriptions.get(parts[2]);
			if (!subscription) return missing(parts[2]);
			subscription.status = "canceled";
			return json(200, subscription);
		}
		return json(404, {
			error: {
				type: "invalid_request_error",
				message: "Unrecognized request URL",
			},
		});
	}

	const server: StripeServer = {
		fetch: handle,
		requests,
		holds: (sessionId) => sessions.has(sessionId),
		subscribeAt(sessionId) {
			const session = sessions.get(sessionId);
			if (!session) throw new Error(`no session ${sessionId}`);
			const id = next("sub");
			const subscription = clone(subscriptionTemplate) as Json;
			const item = ((subscription.items as Json).data as Json[])[0] as Json;
			(item.price as Json).id = session.price;
			subscriptions.set(
				id,
				Object.assign(subscription, {
					id,
					customer: session.customer ?? next("cus"),
					metadata:
						session.reference === null ? {} : { reference: session.reference },
				}),
			);
			Object.assign(session, {
				subscription: id,
				status: "complete",
				payment_status: "paid",
			});
			return id;
		},
		keepSubscription(subscription) {
			subscriptions.set(String(subscription.id), clone(subscription));
		},
		settle(sessionId) {
			const session = sessions.get(sessionId);
			if (!session) throw new Error(`no session ${sessionId}`);
			const manual = session.capture_method === "manual";
			const intent = clone(paymentIntent) as Json;
			const amount = session.amount_total as number;
			Object.assign(intent, {
				id: next("pi"),
				amount,
				currency: session.currency,
				capture_method: manual ? "manual" : "automatic_async",
				status: manual ? "requires_capture" : "succeeded",
				amount_received: manual ? 0 : amount,
				amount_capturable: manual ? amount : 0,
				latest_charge: {
					...(intent.latest_charge as Json),
					id: next("ch"),
					amount,
					amount_captured: manual ? 0 : amount,
					amount_refunded: 0,
					currency: session.currency,
				},
			});
			intents.set(intent.id as string, intent);
			Object.assign(session, {
				payment_intent: intent.id,
				status: "complete",
				payment_status: manual ? "unpaid" : "paid",
			});
		},
	};
	stripeServers.push(server);
	return server;
}

/** A normalized subscription, as Stripe writes it. */
function stripeSubscriptionOf(subscription: Subscription): Json {
	const body = clone(subscriptionTemplate) as Json;
	const item = ((body.items as Json).data as Json[])[0] as Json;
	(item.price as Json).id = subscription.plan;
	if (subscription.currentPeriodEnd !== undefined) {
		item.current_period_end = Math.floor(
			subscription.currentPeriodEnd.getTime() / 1000,
		);
	}
	return Object.assign(body, {
		id: subscription.id,
		customer: subscription.customer,
		status:
			subscription.status === "cancelled" ? "canceled" : subscription.status,
		cancel_at_period_end: subscription.cancelAtPeriodEnd ?? false,
		metadata:
			subscription.reference === undefined
				? {}
				: { reference: subscription.reference },
	});
}

/** The type and object of the Stripe event of a subscription. */
function subscriptionEventOf(event: PaymentEvent): Json | undefined {
	switch (event.type) {
		case "subscription.started":
			return {
				type: "customer.subscription.created",
				data: { object: stripeSubscriptionOf(event.subscription) },
			};
		case "subscription.updated":
			return {
				type: "customer.subscription.updated",
				data: {
					object: stripeSubscriptionOf(event.subscription),
					previous_attributes: { latest_invoice: "in_0Fixture" },
				},
			};
		case "subscription.payment_failed": {
			const { data } = clone(invoicePaymentFailed);
			data.object.customer = event.subscription.customer;
			data.object.parent.subscription_details.subscription =
				event.subscription.id;
			return { type: "invoice.payment_failed", data };
		}
		case "subscription.cancelled":
			return {
				type: "customer.subscription.deleted",
				data: {
					object: {
						id: event.subscriptionId,
						object: "subscription",
						status: "canceled",
					},
				},
			};
		default:
			return undefined;
	}
}

/** The body of a Stripe event for a normalized one, as Stripe sends it. */
export function stripeEventOf(event: PaymentEvent): string {
	const created = Math.floor(Date.now() / 1000);
	if (event.type === "paid" || event.type === "failed") {
		return JSON.stringify({
			id: `evt_${event.id}`,
			object: "event",
			api_version: "2025-03-31.basil",
			created,
			type:
				event.type === "paid"
					? "checkout.session.completed"
					: "checkout.session.async_payment_failed",
			livemode: false,
			data: {
				object: {
					id: event.paymentId,
					object: "checkout.session",
					amount_total: event.amount?.amount,
					currency: event.amount?.currency.toLowerCase(),
					payment_status: event.type === "paid" ? "paid" : "unpaid",
					status: "complete",
				},
			},
		});
	}
	const subscription = subscriptionEventOf(event);
	if (subscription !== undefined) {
		return JSON.stringify({
			id: `evt_${event.id}`,
			object: "event",
			api_version: "2025-03-31.basil",
			created,
			livemode: false,
			...subscription,
		});
	}
	throw new Error(`no fixture for ${event.type}`);
}

/** A webhook request signed as Stripe signs it (`Stripe-Signature: t=...,v1=...`). */
export function stripeWebhookOf(
	body: string,
	{
		timestamp,
		secret = STRIPE_WEBHOOK_SECRET,
	}: { timestamp: number; secret?: string },
): PaymentWebhookRequest {
	const signature = createHmac("sha256", secret)
		.update(`${timestamp}.${body}`)
		.digest("hex");
	const headers = new Map([
		["stripe-signature", `t=${timestamp},v1=${signature}`],
	]);
	return {
		header: (name) => headers.get(name.toLowerCase()),
		body: new TextEncoder().encode(body),
	};
}
