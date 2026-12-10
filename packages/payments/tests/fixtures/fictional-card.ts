/**
 * A fictitious card adapter written for the tests, with a wire format of its
 * own: orders (`ord-...`) instead of payments, amounts as decimal strings,
 * upper-case states, and webhooks signed as Standard Webhooks with a body of
 * its own. It declares capture, refund and verifyWebhook, and no
 * subscriptions, so the kit tests what it declares and checks the rest throws.
 */
import { createHmac } from "node:crypto";
import {
	InvalidWebhookSignature,
	moneyFromDecimal,
	moneyToDecimal,
} from "@afora/core";
import { verifyWebhook } from "@afora/core/adapters";
import {
	card,
	type PaymentEvent,
	type PaymentGateway,
	PaymentNotFound,
	type PaymentWebhookRequest,
	paymentGatewayOf,
} from "@afora/payments";

interface Order {
	readonly ref: string;
	readonly total: string;
	readonly cur: string;
	state: "OPEN" | "HELD" | "CAPTURED" | "VOID";
	capturedTotal: string;
	returnedTotal: string;
	readonly hold: boolean;
}

const WEBHOOK_KEY = btoa("fictional-card-webhook-key");
export const FICTIONAL_WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY}`;

const ledgers: Map<string, Order>[] = [];
let counter = 0;

/** The provider's test helper: the cardholder completes the order. */
export function fictionalComplete(orderId: string): void {
	for (const ledger of ledgers) {
		const order = ledger.get(orderId);
		if (!order) continue;
		order.state = order.hold ? "HELD" : "CAPTURED";
		if (!order.hold) order.capturedTotal = order.total;
		return;
	}
	throw new Error(`no order ${orderId}`);
}

export function fictionalCard(): PaymentGateway<typeof card> {
	const ledger = new Map<string, Order>();
	ledgers.push(ledger);
	const orderOf = (id: string): Order => {
		const order = ledger.get(id);
		if (!order) {
			throw new PaymentNotFound({
				source: "fictionalCard",
				details: { gateway: "fictionalCard", id },
			});
		}
		return order;
	};
	const paymentOf = (id: string) => {
		const order = orderOf(id);
		const money = (text: string) => ({
			amount: moneyFromDecimal(text, order.cur),
			currency: order.cur,
		});
		const captured = money(order.capturedTotal);
		const returned = money(order.returnedTotal);
		return {
			id,
			method: "card",
			status:
				order.state === "OPEN"
					? ("pending" as const)
					: order.state === "HELD"
						? ("authorized" as const)
						: order.state === "VOID"
							? ("cancelled" as const)
							: returned.amount >= captured.amount && returned.amount > 0
								? ("refunded" as const)
								: ("paid" as const),
			amount: money(order.total),
			captured,
			refunded: returned,
			reference: order.ref,
		};
	};
	return paymentGatewayOf({
		name: "fictionalCard",
		methods: [card],
		async charge(intent) {
			const id = `ord-${String(++counter).padStart(4, "0")}`;
			const currency = intent.amount.currency;
			ledger.set(id, {
				ref: intent.reference ?? id,
				total: moneyToDecimal(intent.amount.amount, currency),
				cur: currency,
				state: "OPEN",
				capturedTotal: moneyToDecimal(0, currency),
				returnedTotal: moneyToDecimal(0, currency),
				hold: (intent.input as { capture?: string }).capture === "manual",
			});
			return {
				id,
				status: "pending",
				instructions: {
					redirectUrl: `https://checkout.fictional.example/orders/${id}`,
				},
			};
		},
		find: async (id) => paymentOf(id),
		capabilities: {
			async capture(payment, amount) {
				const order = orderOf(payment.id);
				order.state = "CAPTURED";
				order.capturedTotal = moneyToDecimal(amount.amount, order.cur);
				return paymentOf(payment.id);
			},
			async refund(payment, { amount, id }) {
				const order = orderOf(payment.id);
				const returned =
					moneyFromDecimal(order.returnedTotal, order.cur) + amount.amount;
				order.returnedTotal = moneyToDecimal(returned, order.cur);
				return {
					id,
					paymentId: payment.id,
					method: "card",
					amount,
					status: "succeeded",
				};
			},
			async verifyWebhook(request) {
				const failure = await verifyWebhook(
					{ scheme: "standard-webhooks", secret: { env: [] } },
					[FICTIONAL_WEBHOOK_SECRET],
					request,
				);
				if (failure !== undefined) {
					throw new InvalidWebhookSignature({
						source: "fictionalCard",
						details: { scheme: "standard-webhooks", reason: failure },
					});
				}
				const body = JSON.parse(new TextDecoder().decode(request.body)) as {
					kind: string;
					notice: string;
					order: { id: string; total: string; cur: string; ref?: string };
				};
				if (body.kind !== "order.completed") return [];
				const event: PaymentEvent = {
					type: "paid",
					id: body.notice,
					method: "card",
					paymentId: body.order.id,
					amount: {
						amount: moneyFromDecimal(body.order.total, body.order.cur),
						currency: body.order.cur,
					},
					...(body.order.ref ? { reference: body.order.ref } : {}),
				};
				return [event];
			},
		},
	});
}

/** The provider's webhook for a normalized `paid` event, signed as Standard Webhooks. */
export function fictionalWebhookOf(
	event: PaymentEvent,
	{ timestamp, valid }: { timestamp: number; valid: boolean },
): PaymentWebhookRequest {
	if (event.type !== "paid") throw new Error(`no fixture for ${event.type}`);
	const body = JSON.stringify({
		kind: "order.completed",
		notice: `ntc-${event.id}`,
		order: {
			id: event.paymentId,
			total: moneyToDecimal(event.amount.amount, event.amount.currency),
			cur: event.amount.currency,
		},
	});
	const id = `msg-${timestamp}`;
	const key = Buffer.from(valid ? WEBHOOK_KEY : btoa("another-key"), "base64");
	const signature = createHmac("sha256", key)
		.update(`${id}.${timestamp}.${body}`)
		.digest("base64");
	const headers = new Map([
		["webhook-id", id],
		["webhook-timestamp", String(timestamp)],
		["webhook-signature", `v1,${signature}`],
	]);
	return {
		header: (name) => headers.get(name.toLowerCase()),
		body: new TextEncoder().encode(body),
	};
}
