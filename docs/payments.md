# Payments

`@afora/payments` is the contract of a payment service, independent of any gateway. An application charges, captures, refunds, subscribes and reads webhooks through one interface, `PaymentGateway`, and the gateway behind it can change, or be replaced by one in memory in tests, without touching the use cases. Ways to pay are plugins: `card` and `pix` are built in, and a method added later does not change the contract.

```bash
bun add @afora/core @afora/payments
# or: npm install @afora/core @afora/payments
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module (no `node:` import, no `Buffer`), so it loads on Bun, Node >= 22, browsers and Workers. It has three entries:

| Entry                     | What it has                                                                                      | Tier         |
| ------------------------- | ------------------------------------------------------------------------------------------------ | ------------ |
| `@afora/payments`         | The contract, the methods `card` and `pix`, `paymentGatewayOf`, `paymentRouterOf`, the exceptions. | stable       |
| `@afora/payments/testing` | `memoryGateway()` and the contract test kit `paymentGatewayContract`.                            | stable       |
| `@afora/payments/std`     | The Stripe adapter and `apiPix`, a generic adapter of the Pix API specification.                 | experimental |

## A use case that takes payments

`Payments` is the service `serviceOf<PaymentGateway>("payments")`. A use case declares it among its dependencies, the application gives a gateway in `services.payments`, and a test gives one in memory with `execute`:

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { Payments } from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";

class Checkout extends useCaseOf({
	name: "Checkout",
	blueprint: blueprintOf((ctx) => ({ order: ctx.string, cents: ctx.integer })),
	response: blueprintOf((ctx) => ({ paymentId: ctx.string, brCode: ctx.string })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const charge = await payments.charge({
			method: "pix",
			amount: { amount: this.input.cents, currency: "BRL" },
			reference: this.input.order,
		});
		// The instructions are typed by the method: txid, brCode and expiresAt for Pix.
		return { paymentId: charge.id, brCode: charge.instructions.brCode };
	}
}

// In a test, with no network:
await new Checkout({ order: "o-1", cents: 1990 }).execute({ payments: memoryGateway() });
```

Amounts are `moneyOf` values (`MoneyValue`): an integer of minor units and its ISO 4217 code, so `{ amount: 1990, currency: "BRL" }` is R$ 19,90.

## The contract

| Member                         | What it does                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `charge(intent)`               | Charges `intent.amount` by `intent.method` and gives a `Charge`: the `Payment` and the `instructions` of the method. |
| `find(id)`                     | The `Payment` with this id; `PaymentNotFound` when there is none.                                                 |
| `capture(payment, { amount? })` | Captures an authorized payment, all of it or `amount`. Optional capability.                                      |
| `refund(payment, { amount?, id? })` | Refunds all that is left of a payment, or `amount`. Optional capability.                                     |
| `subscribe(plan, customer)` / `cancel(id)` | A subscription of a customer to a plan, ids at the gateway. Optional capabilities, declared together.   |
| `verifyWebhook(request)`       | Checks the signature and gives the normalized `PaymentEvent`s. Optional capability.                               |
| `methods`, `capabilities`, `supports(method)`, `has(capability)`, `methodOf(name)` | What the gateway declares.                                    |

An intent is `{ method, amount, reference?, description?, input? }`, where `input` is what the method asks for, checked by its blueprint. A `Payment` is `{ id, method, status, amount, captured, refunded, reference?, endToEndId? }`, and `status` is `pending`, `authorized`, `paid`, `failed`, `cancelled` or `refunded`. `capture` and `refund` take the payment as `charge` or `find` gave it, not an id: what was captured and refunded is in it, so the checks below need no call.

These are refused with `InvalidPaymentRequest` before the gateway's own code runs, for every gateway made with `paymentGatewayOf`:

- an amount that is not a positive integer of minor units with a currency;
- a currency the method does not take (Pix in anything but BRL);
- an input its method's blueprint rejects (a txid out of the specification);
- a capture above what was authorized, or of a payment that is not authorized;
- a refund above what was captured and not refunded yet, or in another currency.

A method the gateway does not take throws `PaymentMethodNotSupported`; a capability it does not declare, or that the method lacks (a Pix payment has no capture), throws `PaymentCapabilityMissing`.

`PaymentEvent` is one of `paid`, `failed`, `refunded` (the amount of that refund) and `subscription.cancelled`, each with the `id` of the event at the gateway (the key to process it once) and its `method`. `verifyWebhook` gives a list, since a Pix notification can carry several transactions; an event the contract has no type for gives none.

## Methods

A method is a plugin made by `paymentMethodOf({ name, input, instructions, currencies?, capture?, check? })`: `input` is the blueprint of what a charge of it takes, `instructions` the blueprint of what the payer receives, `currencies` those it takes, `capture` whether a payment can be authorized now and captured later, and `check` holds the rules beyond the blueprints, run around every gateway of it. The instructions a gateway gives are checked by the method's blueprint before the caller sees them (`InvalidPaymentResponse` otherwise).

- **`card`**: `input` is `{ returnUrl, cancelUrl?, capture?: "automatic" | "manual" }`, the instructions are `{ redirectUrl }`, the page of the gateway the payer is sent to. It can be captured later.
- **`pix`**: by the specification of the Banco Central do Brasil. BRL only and no capture. `input` is `{ txid?, expiresIn?, dueDate?, payer? }`: a txid of 26 to 35 letters and digits (a new one by default), the seconds an immediate charge stays payable, or a due date with the payer (name and CPF or CNPJ). The instructions are `{ txid, brCode, expiresAt }`; the BR Code is checked with its CRC16 (`InvalidBrCode`), and against the amount of the charge (`InvalidPaymentResponse`), before the payer sees it. A refund (devolução) goes by the `endToEndId` of the payment.

The BR Code helpers are exported: `readBrCode(text)` reads the EMV fields and checks the CRC16 (CRC-16/CCITT-FALSE), throwing `InvalidBrCode` with the reason; `brCodeOf({ key | url, amount?, merchantName, merchantCity, txid? })` writes one; `crc16`, `isTxid`, `isEndToEndId` and `txidOf` are there too.

## Several gateways: the router

`paymentRouterOf({ card: a, pix: b })` joins gateways into one service, bound like any gateway in `services.payments`:

- `charge`, `capture` and `refund` go to the gateway of the payment's method; a method with no route throws `PaymentMethodNotSupported`;
- `find` asks each gateway in order until one has the payment;
- `subscribe` and `cancel` go to the first gateway that declares them;
- a webhook goes to the gateway of its `route` (a method or a gateway name, set on the request); without one, to each gateway that verifies webhooks until one trusts it.

A route whose gateway does not take its method throws `InvalidPaymentDeclaration` at declaration.

## Webhooks

`verifyWebhook` reads the shape of `@afora/core/adapters`: `{ header(name), body, now? }`, the body byte for byte as received. `paymentWebhookRequestOf(request, route?)` makes one from a web `Request`. A request the gateway does not trust throws `InvalidWebhookSignature`, the exception of `@afora/core` (401), whose `details.reason` says why (`missing_signature`, `malformed_signature`, `expired`, `mismatch`) without the message saying it. The adapters of `std` verify through `verifyWebhook` of `@afora/core/adapters`, with Web Crypto and a constant-time compare.

## Testing

`memoryGateway(options?)` is a gateway in memory for `card` and `pix`, with every capability and no network. `pay(id)` and `fail(id)` move a payment as a payer would, `webhookOf(events)` signs a webhook its `verifyWebhook` trusts, and `calls()` lists the calls that reached its own code, so a test can check that a refusal made none. `options` choose the `methods`, the `capabilities` and a `decline` rule.

`paymentGatewayContract({ describe, it, expect }, settings)` is the contract test kit, built on `serviceContract` of `@afora/core/testing`. It runs against any gateway, and tests only what the gateway declares: each method it takes is charged and found; each capability it declares is exercised, and each it does not declare must throw `PaymentCapabilityMissing`; the refusals above are checked for each. `settings` give `create` (a factory that returns the gateway, not a promise), and when the gateway needs them: `settle(gateway, payment)`, how the test environment makes a payment paid (without it, the cases that need a settled payment are not run); `webhook.request(gateway, { event, timestamp, valid })`, how the provider signs a request (and `timestamped: false` when its signature covers no timestamp); `subscription: { plan, customer }`; `intents` for a method that is not built in; `use`, the name of its catalog entry.

```ts
import { describe, expect, it } from "bun:test";
import { memoryGateway, paymentGatewayContract } from "@afora/payments/testing";

paymentGatewayContract(
	{ describe, it, expect },
	{
		name: "memory",
		create: () => memoryGateway(),
		settle: (gateway, payment) => gateway.pay(payment.id),
		webhook: {
			request: (gateway, { event, timestamp, valid }) =>
				gateway.webhookOf([event], {
					timestamp,
					...(valid ? {} : { secret: `whsec_${btoa("another secret")}` }),
				}),
		},
		subscription: { plan: "plan_1", customer: "customer_1" },
	},
);
```

A bad signature, a stale timestamp and a changed body must each throw `InvalidWebhookSignature`; those three run in a group of their own, since the exception is of the layer `output` and `serviceContract` expects errors of the layer `service`.

## Ready adapters: `@afora/payments/std`

Both adapters call their provider through `fetch`, and both are **experimental**. Each is promoted to stable when the kit also passes against the provider's test mode or sandbox in a scheduled CI job, not only against fixtures. Until then their options and behavior may change in any release.

**Stripe.** `stripe({ secretKey, webhookSecrets?, tolerance?, apiBase?, fetch? })` is a gateway for `card`. A charge is a Checkout Session: its `url` is the redirect and its id is the payment id. `capture` and `refund` go through the session's PaymentIntent, `subscribe` creates a subscription of a customer to a price, and `verifyWebhook`, declared when `webhookSecrets` are given, reads `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `refund.created` and `customer.subscription.deleted`. `stripePayments({ secretKey: { env }, webhookSecret?: { env } })` is the same gateway as a catalog builder (`{ "use": "stripe" }` in an `afora.json`), which reads the secrets from the process variables the options name. `packages/payments/tests/stripe-live.test.ts` runs the kit against Stripe's test mode when `STRIPE_SECRET_KEY` is an `sk_test_` key, is skipped without one, and fails on a live key.

**API Pix.** `apiPix({ baseUrl, oauth, key, fetch?, webhook? })` is a gateway for `pix` over the Pix API specification, for any provider that follows it: `PUT /cob/{txid}` for an immediate charge and `PUT /cobv/{txid}` for one with a due date, `GET` of both, refunds by `PUT /pix/{e2eid}/devolucao/{id}`, and the webhook body (`{ "pix": [...] }`). Tokens come from OAuth2 client credentials (`oauth: { clientId, clientSecret, tokenUrl?, scope? }`) and are kept until they expire. Mutual TLS comes from the `fetch` the application passes, one that presents the client certificate (Bun's `tls` option, an undici `Agent`, a Workers mTLS binding); the package opens no TLS connection of its own. The specification authenticates webhooks by mutual TLS at the server; `webhook` adds a signature check on top (`{ scheme: "hmac-sha256", header, secrets }`, or another scheme of `@afora/core/adapters`), and without it `verifyWebhook` is not declared.

## Writing a gateway

A gateway is a function that returns `paymentGatewayOf({ name, methods, charge, find, capabilities })`. `charge` gets an intent already checked (and its input parsed) and gives `{ id, status, instructions }`; `find` gives a `Payment` or throws `PaymentNotFound`; `capabilities` holds the optional `capture`, `refund`, `subscribe` with `cancel`, and `verifyWebhook`, each called only after the shared checks. What the gateway throws is an exception of the layer `service` (`PaymentDeclined`, `PaymentNotFound`, `PaymentGatewayFailed`, or one of its own), except `InvalidWebhookSignature` for a webhook it does not trust.

```ts
import {
	PaymentNotFound,
	type Payment,
	paymentGatewayOf,
	pix,
	txidOf,
	brCodeOf,
} from "@afora/payments";

export const examplePix = () => {
	const charges = new Map<string, Payment>();
	return paymentGatewayOf({
		name: "examplePix",
		methods: [pix],
		async charge(intent) {
			const txid = txidOf();
			const zero = { amount: 0, currency: "BRL" };
			charges.set(txid, {
				id: txid,
				method: "pix",
				status: "pending",
				amount: intent.amount,
				captured: zero,
				refunded: zero,
			});
			return {
				id: txid,
				status: "pending",
				instructions: {
					txid,
					brCode: brCodeOf({
						url: `pix.example.com/qr/${txid}`,
						merchantName: "EXAMPLE",
						merchantCity: "SAO PAULO",
					}),
					expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				},
			};
		},
		async find(id) {
			const payment = charges.get(id);
			if (!payment) {
				throw new PaymentNotFound({ source: "examplePix", details: { gateway: "examplePix", id } });
			}
			return payment;
		},
	});
};
```

A gateway published as a package, such as a third-party Pix package, does three things:

1. It exports the gateway made with `paymentGatewayOf`, and a builder made with `serviceFactoryOf` of `@afora/core/adapters` whose options are JSON, so an `afora.json` can name it.
2. It runs `paymentGatewayContract` in its tests, with `use` set to the name of its catalog entry.
3. It names itself in the `"afora".services` field of its package.json, where codegen and `@afora/mcp` find catalogs without importing the package ([afora.json](afora-json.md#services-from-a-catalog)):

```json
{
	"name": "pix-gateway-example",
	"afora": {
		"services": [
			{
				"name": "examplePix",
				"module": "pix-gateway-example",
				"export": "examplePix",
				"description": "A Pix gateway.",
				"options": { "type": "object", "properties": { "account": { "type": "string" } } }
			}
		]
	}
}
```

`packages/payments/tests/fixtures/outside-pix` is such a package, written as an outside one would be: it imports only the published entries and passes the same kit as the gateways of this repository.

## Exceptions

| Exception                   | Layer   | When                                                                                       |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `InvalidPaymentRequest`     | service | A request refused before any call; `details.reason`, and `details.issues` from a blueprint. |
| `PaymentMethodNotSupported` | service | A method the gateway (or the router) has no route for.                                     |
| `PaymentCapabilityMissing`  | service | A capability the gateway does not declare, or the method lacks.                            |
| `PaymentDeclined`           | service | The gateway refused the payment.                                                           |
| `PaymentNotFound`           | service | No payment with this id.                                                                   |
| `PaymentGatewayFailed`      | service | The gateway could not be reached, or answered with an error not mapped to another.         |
| `InvalidPaymentResponse`    | service | The gateway answered with something the contract does not allow.                           |
| `InvalidBrCode`             | service | A BR Code that is not well formed, or whose CRC16 does not match.                          |
| `InvalidPaymentDeclaration` | service | `paymentMethodOf`, `paymentGatewayOf` or `paymentRouterOf` was given what it cannot use.    |
| `InvalidWebhookSignature`   | output  | From `@afora/core`: a webhook the gateway does not trust.                                  |
