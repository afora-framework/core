/**
 * A fictitious third-party Pix package. It knows nothing of afora's own
 * adapters: it talks to its provider in its own wire format (here a sandbox
 * in memory, with amounts in cents as strings and its own statuses) and
 * gives afora a gateway made with `paymentGatewayOf`. It imports only the
 * published entries of `@afora/core` and `@afora/payments`.
 */
import { InvalidWebhookSignature } from "@afora/core";
import { serviceFactoryOf, verifyWebhook } from "@afora/core/adapters";
import {
	brCodeOf,
	type PaymentEvent,
	type PaymentGateway,
	PaymentNotFound,
	paymentGatewayOf,
	pix,
	txidOf,
} from "@afora/payments";

/** What the provider of this package keeps for a charge, in its own format. */
interface SandboxCharge {
	readonly reference: string;
	readonly cents: string;
	state: "WAITING" | "SETTLED" | "RETURNED";
	e2e?: string;
	returnedCents: number;
}

/** The provider's sandbox: one book per account name. */
const books = new Map<string, Map<string, SandboxCharge>>();
let counter = 0;

/** The sandbox helper a real package would document: a payer pays `txid`. */
export function sandboxPay(txid: string): void {
	for (const book of books.values()) {
		const charge = book.get(txid);
		if (charge === undefined) continue;
		charge.state = "SETTLED";
		charge.e2e = `E99999999202612101200${String(++counter).padStart(11, "0")}`;
		return;
	}
	throw new Error(`the sandbox has no charge ${txid}`);
}

/** The secret its webhooks are signed with, in the sandbox. */
export const SANDBOX_WEBHOOK_SECRET = "outside-sandbox-secret";

/** What the gateway's builder takes: JSON, so `afora.json` can name it. */
export interface OutsidePixOptions {
	readonly account: string;
}

/** Makes the gateway itself. */
export function outsidePixGateway({
	account,
}: OutsidePixOptions): PaymentGateway<typeof pix> {
	const book = new Map<string, SandboxCharge>();
	books.set(`${account}#${++counter}`, book);
	const found = (txid: string): SandboxCharge => {
		const charge = book.get(txid);
		if (charge === undefined) {
			throw new PaymentNotFound({
				source: "outsidePix",
				details: { gateway: "outsidePix", id: txid },
			});
		}
		return charge;
	};
	return paymentGatewayOf({
		name: "outsidePix",
		methods: [pix],
		async charge(intent) {
			const txid = (intent.input as { txid?: string }).txid ?? txidOf();
			book.set(txid, {
				reference: intent.reference ?? txid,
				cents: String(intent.amount.amount),
				state: "WAITING",
				returnedCents: 0,
			});
			return {
				id: txid,
				status: "pending",
				instructions: {
					txid,
					brCode: brCodeOf({
						key: "outside@pix.example",
						amount: intent.amount,
						merchantName: "OUTSIDE SANDBOX",
						merchantCity: "RECIFE",
						txid: txid.slice(0, 25),
					}),
					expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				},
			};
		},
		async find(txid) {
			const charge = found(txid);
			const amount = { amount: Number(charge.cents), currency: "BRL" };
			return {
				id: txid,
				method: "pix",
				status:
					charge.state === "WAITING"
						? "pending"
						: charge.returnedCents >= Number(charge.cents)
							? "refunded"
							: "paid",
				amount,
				captured: {
					amount: charge.state === "WAITING" ? 0 : amount.amount,
					currency: "BRL",
				},
				refunded: { amount: charge.returnedCents, currency: "BRL" },
				reference: charge.reference,
				...(charge.e2e ? { endToEndId: charge.e2e } : {}),
			};
		},
		capabilities: {
			async refund(payment, { amount, id }) {
				const charge = found(payment.id);
				charge.returnedCents += amount.amount;
				if (charge.returnedCents >= Number(charge.cents))
					charge.state = "RETURNED";
				return {
					id,
					paymentId: payment.id,
					method: "pix",
					amount,
					status: "succeeded",
				};
			},
			async verifyWebhook(request) {
				const failure = await verifyWebhook(
					{
						scheme: "hmac-sha256",
						header: "x-outside-signature",
						prefix: "sha256=",
						encoding: "base64",
						secret: { env: [] },
					},
					[SANDBOX_WEBHOOK_SECRET],
					request,
				);
				if (failure !== undefined) {
					throw new InvalidWebhookSignature({
						source: "outsidePix",
						details: { scheme: "hmac-sha256", reason: failure },
					});
				}
				const body = JSON.parse(new TextDecoder().decode(request.body)) as {
					notifications?: {
						kind: string;
						txid: string;
						e2e: string;
						cents: string;
					}[];
				};
				const events: PaymentEvent[] = [];
				for (const item of body.notifications ?? []) {
					if (item.kind !== "SETTLED") continue;
					events.push({
						type: "paid",
						id: item.e2e,
						method: "pix",
						paymentId: item.txid,
						amount: { amount: Number(item.cents), currency: "BRL" },
						endToEndId: item.e2e,
					});
				}
				return events;
			},
		},
	});
}

/** The builder of the service catalog: `{ "use": "outsidePix", "options": { "account": "..." } }`. */
export const outsidePix = (options: OutsidePixOptions) =>
	serviceFactoryOf({
		name: "outsidePix",
		options,
		create: (_scope, settings) => outsidePixGateway(settings),
	});

/** Signs a sandbox notification as the provider does. */
export async function sandboxWebhook(
	notifications: readonly {
		kind: string;
		txid: string;
		e2e: string;
		cents: string;
	}[],
	secret = SANDBOX_WEBHOOK_SECRET,
) {
	const body = JSON.stringify({ notifications });
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
	);
	const header = `sha256=${btoa(String.fromCharCode(...signature))}`;
	return {
		header: (name: string) =>
			name.toLowerCase() === "x-outside-signature" ? header : undefined,
		body: new TextEncoder().encode(body),
	};
}
