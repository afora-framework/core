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

`Payments` is the service `serviceOf<PaymentGateway>("payments")`, typed for `card` and `pix`; `paymentsOf(card, pix, boleto)` is the same service typed for a method of a third-party package too, which a gateway or router taking those methods binds to. A use case declares it among its dependencies, the application gives a gateway in `services.payments`, and a test gives one in memory with `execute`:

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
| `findSubscription(id)`         | The `Subscription` with this id as it is now, cancelled or not; `PaymentNotFound` when there is none. Optional capability. |
| `subscriptionCheckout(request)` | Opens a page of the gateway where someone subscribes, and gives `{ id, redirectUrl }`. Optional capability.    |
| `customerPortal({ customer, returnUrl })` | Makes a link to the page where a customer manages the billing, and gives `{ redirectUrl, expiresAt? }`. Optional capability. |
| `changeSubscription(id, plan)` | Moves a subscription in force to another plan, and gives it as it is then; `PaymentNotFound` when there is no such subscription or plan. Optional capability. |
| `verifyWebhook(request)`       | Checks the signature and gives the normalized `PaymentEvent`s. Optional capability.                               |
| `methods`, `capabilities`, `supports(method)`, `has(capability)`, `methodOf(name)` | What the gateway declares.                                    |

An intent is `{ method, amount, reference?, description?, input? }`, where `input` is what the method asks for, checked by its blueprint. A `Payment` is `{ id, method, status, amount, captured, refunded, reference?, endToEndId? }`, and `status` is `pending`, `authorized`, `paid`, `failed`, `cancelled` or `refunded`. `capture` and `refund` take the payment as `charge` or `find` gave it, not an id. The checks below run first against that object, so an obvious refusal makes no call; then `paymentGatewayOf` reads the payment again with the gateway's `find` and checks the amounts, the currency, the status and the `endToEndId` the gateway holds, refusing with `InvalidPaymentRequest` a copy that disagrees with them (an older one, or one edited). The limits never rest on the caller's object, and since every gateway has `find`, none skips this. The gateway's own code gets the payment it holds. What `find` gives is checked too: nothing, a payment without its method, status or amounts, or a payment of another id is `InvalidPaymentResponse`.

Captures and refunds of one payment run one at a time **in this process**: two refunds of the whole amount at once give one refund and one `InvalidPaymentRequest`. The guarantee stops at the process. Two servers, or two workers, can still pass the checks against the same stored payment at once, so a gateway must let the provider enforce the cap across processes (an idempotency key, the provider's own refusal of a refund above what is left).

These are refused with `InvalidPaymentRequest` before the gateway's own code runs, for every gateway made with `paymentGatewayOf`:

- an amount that is not a positive integer of minor units with a currency;
- a currency the method does not take (Pix in anything but BRL);
- an input its method's blueprint rejects (a txid out of the specification);
- a capture above what was authorized, or of a payment that is not authorized;
- a refund above what was captured and not refunded yet, or in another currency;
- a payment object that is not the one the gateway holds now.

A method the gateway does not take throws `PaymentMethodNotSupported`; a capability it does not declare, or that the method lacks (a Pix payment has no capture), throws `PaymentCapabilityMissing`. `charge` requires `input` in its type when the method's input has a required field (`returnUrl` for `card`), and leaves it optional otherwise.

A `Subscription` is `{ id, plan, customer, status, retriesEnded?, currentPeriodEnd?, cancelAtPeriodEnd?, reference? }`. `status` is `active`, `past_due` (it was active, and a renewal was not paid), `incomplete` (not in force: its first payment has not gone through, or the gateway holds it paused) or `cancelled`. `retriesEnded` is `true` on one that is `past_due` when the gateway tries the payment no more, and absent when the gateway does not say it. `currentPeriodEnd` is a `Date`, `cancelAtPeriodEnd` says that a cancellation is scheduled for it, and `reference` is the application's own, when the gateway holds one.

`PaymentEvent` is one of `paid`, `failed`, `refunded` (the amount of that refund), `subscription.started`, `subscription.updated`, `subscription.payment_failed` (these three with the `subscription`) and `subscription.cancelled` (with the `subscriptionId`), each with the `id` of the event at the gateway (the key to process it once) and its `method`. `verifyWebhook` gives a list, since a Pix notification can carry several transactions; an event the contract has no type for gives none. An event of a connected account has its `account` too: a platform reads back what such an event says, `paid` as much as `subscription.started`, before it acts on it. See [Webhooks](#webhooks).

## Starting a subscription

`subscribe(plan, customer)` is for a customer the gateway already knows and can charge. Someone who subscribes for the first time types a card on a page of the gateway, which `subscriptionCheckout` opens:

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { Payments } from "@afora/payments";

class SubscribeAccount extends useCaseOf({
	name: "SubscribeAccount",
	blueprint: blueprintOf((ctx) => ({ accountId: ctx.string })),
	response: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
	dependencies: { payments: Payments },
	access: { owner: { input: "accountId" } },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const { redirectUrl } = await payments.subscriptionCheckout({
			plan: "plan_pro",
			reference: this.input.accountId,
			returnUrl: "https://app.example/billing/done",
			cancelUrl: "https://app.example/plans",
		});
		return { redirectUrl };
	}
}
```

The request is `{ plan, customer?, reference, returnUrl, cancelUrl?, quantity? }`. `customer` is the id of one at the gateway, when the application has it; the gateway makes one otherwise. It comes from the caller's own record, never from the input of the operation: the page may show the email and the saved card of that customer, and the subscription is charged to them. `returnUrl` and `cancelUrl` are absolute `https:` URLs (`http:` is allowed for `localhost`, `127.0.0.1` and `[::1]`, for development) with no username or password, and `quantity` is a positive integer, 1 by default. What does not fit is refused with `InvalidPaymentRequest` before any call.

**The return to `returnUrl` proves nothing.** Anyone can open that address, and someone who paid may never reach it. The subscription counts when `subscription.started` arrives by webhook, and its `subscription.reference` says which account it is for, unless the event has an `account`: see [Webhooks](#webhooks). The `id` that `subscriptionCheckout` gives is the one of the checkout, not of the subscription. Each call opens another checkout, and two completed ones are two subscriptions: check the copy of the account before opening one.

In a test, `completeCheckout(id)` of `memoryGateway()` subscribes as the payer would and gives the subscription; `raise("subscription.started", subscription.id)` gives its event.

## Keeping a copy of a subscription

An application that sells plans usually keeps a copy of each subscription, to decide what an account may do without calling the gateway each time. Four events say that it changed:

| Event                         | When                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `subscription.started`        | It is active for the first time.                                                                                       |
| `subscription.updated`        | A renewal, a change of plan or of status, a cancellation scheduled for the end of the period or withdrawn.             |
| `subscription.payment_failed` | A payment of it failed: a renewal (`status` is `past_due`) or the first one (`incomplete`).                            |
| `subscription.cancelled`      | It ended.                                                                                                              |

A gateway may deliver an event twice, and two events out of order, so the `subscription` an event carries can be older than the copy. Take the event as news that something changed, read the subscription with `findSubscription`, and store what it says:

```ts
import type { PaymentEvent, PaymentGateway, Subscription } from "@afora/payments";

export async function syncSubscription(
	payments: PaymentGateway,
	event: PaymentEvent,
	store: (subscription: Subscription) => Promise<void>,
) {
	switch (event.type) {
		case "subscription.started":
		case "subscription.updated":
		case "subscription.payment_failed":
			return store(await payments.findSubscription(event.subscription.id));
		case "subscription.cancelled":
			return store(await payments.findSubscription(event.subscriptionId));
	}
}
```

An event with an `account` is of a connected account, whose subscriptions `findSubscription` does not read: leave it out here, and see [Webhooks](#webhooks).

`store` writes the copy by the id of the subscription, so the same event twice writes the same thing. Two events handled at the same time can still read in one order and write in the other: handle those of one subscription one at a time, for example in a transaction that locks the copy before it reads the gateway.

- **Days of grace.** A renewal that was not paid is `past_due`, not `incomplete`, so an account that paid before can keep its access for some days. Count them from when the copy became `past_due`: a gateway may move `currentPeriodEnd` to the new period before that period is paid.
- **A scheduled cancellation** keeps the subscription `active` with `cancelAtPeriodEnd: true` until `currentPeriodEnd`; `subscription.cancelled` comes then.

In a test, `raise` of `memoryGateway()` moves a subscription and gives the event, with no network:

```ts
import { memoryGateway } from "@afora/payments/testing";

const payments = memoryGateway();
const { id } = await payments.subscribe("plan_pro", "customer_1");

const failed = payments.raise("subscription.payment_failed", id);
const [event] = await payments.verifyWebhook(await payments.webhookOf([failed]));
// event.type is "subscription.payment_failed", and the gateway holds it as past_due.

payments.raise("subscription.updated", id); // paid at last: active, for 30 days more
payments.raise("subscription.updated", id, { cancelAtPeriodEnd: true });
payments.raise("subscription.cancelled", id);
```

[`billable`](plans-and-seats.md#billable) keeps this copy for you, on the tenant that pays, and gives it the plan.

## Letting customers manage their billing

After someone subscribes, they need to change the card or the plan, read invoices and cancel. `customerPortal` makes a link to the page of the gateway for that:

```ts
import {
	blueprintOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { Payments } from "@afora/payments";

class Account extends entityOf(
	blueprintOf((ctx) => ({ owner: ctx.string, customer: ctx.string })),
	{ unique: ["owner"] },
) {}
const Accounts = repositoryOf({ entity: Account, actions: ["create", "findByOwner"] });

const AccountNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "AccountNotFound",
	message: () => "There is no account.",
});

class OpenBilling extends useCaseOf({
	name: "OpenBilling",
	blueprint: blueprintOf(() => ({})), // no customer here
	response: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: { context: { userId: "subject" } }, // who is signed in
	dependencies: { accounts: Accounts, payments: Payments },
}) {
	override async execute({
		accounts = this.dependencies.accounts,
		payments = this.dependencies.payments,
	} = {}) {
		const account = await accounts.findByOwner(this.context.userId);
		if (!account) throw new AccountNotFound({ source: "OpenBilling" });
		const { redirectUrl } = await payments.customerPortal({
			customer: account.customer,
			returnUrl: "https://app.example/billing",
		});
		return { redirectUrl };
	}
}
```

The link opens someone's billing with no other sign-in, so two rules hold:

- **`customer` comes from the caller's own record, never from the input of the operation.** An operation that takes the id of a customer opens the billing of whoever the caller names. The id is `subscription.customer` of the events, kept with the account.
- **The link is made when it is asked for, and is neither stored nor logged.** Send the customer to it at once, and make another the next time. afora writes no value of a response in its log lines or spans, and no exception of `customerPortal` holds the link. Do not declare the operation `idempotent`: [idempotency](idempotency.md) stores the answer, and the link with it.

`returnUrl` is an absolute `https:` URL (`http:` is allowed for `localhost`, `127.0.0.1` and `[::1]`, for development) with no username or password; another is refused with `InvalidPaymentRequest` before any call. A customer the gateway does not know throws `PaymentCustomerNotFound`. `expiresAt` is there when the gateway says until when the link works.

In a test, `memoryGateway({ customers: ["customer_1"] })` knows those customers, and any that subscribed there.

## Methods

A method is a plugin made by `paymentMethodOf({ name, input, instructions, currencies?, capture?, check? })`: `input` is the blueprint of what a charge of it takes, `instructions` the blueprint of what the payer receives, `currencies` those it takes, `capture` whether a payment can be authorized now and captured later, and `check` holds the rules beyond the blueprints, run around every gateway of it. The instructions a gateway gives are checked by the method's blueprint before the caller sees them (`InvalidPaymentResponse` otherwise).

- **`card`**: `input` is `{ returnUrl, cancelUrl?, capture?: "automatic" | "manual" }`, the two URLs web addresses or the scheme of an app (`myapp://checkout/done`), the instructions are `{ redirectUrl }`, the page of the gateway the payer is sent to. It can be captured later. A URL that hides where it goes is refused before any call: one with a username or password, a backslash or a control character, `http:` or `https:` without the two slashes, and `javascript:` and `data:`.
- **`pix`**: by the specification of the Banco Central do Brasil. BRL only and no capture. `input` is `{ txid?, expiresIn?, dueDate?, payer? }`: a txid of 26 to 35 letters and digits (a new one by default), the seconds an immediate charge stays payable, or a due date with the payer (name and CPF or CNPJ). The instructions are `{ txid, brCode, expiresAt }`; the BR Code is checked with its CRC16 (`InvalidBrCode`), and against the amount of the charge (`InvalidPaymentResponse`), before the payer sees it. A refund (devolução) goes by the `endToEndId` of the payment, and its id has 1 to 35 letters and digits; the refund id of another method is the gateway's own business (1 to 255 characters).

The BR Code helpers are exported: `readBrCode(text)` reads the EMV fields and checks the CRC16 (CRC-16/CCITT-FALSE), throwing `InvalidBrCode` with the reason, also for a field id given twice (at the top, in the merchant account `26` or in the additional data `62`) for an amount in `54` that is not a BRL decimal of up to 13 characters, for a field `63` anywhere but last, and for a location (`26`/`25`) in a BR Code that is not dynamic (`01` other than `12`) or that also has a key; `brCodeOf({ key | url, amount?, merchantName, merchantCity, txid? })` writes one; `crc16`, `isTxid`, `isEndToEndId` and `txidOf` are there too.

## Several gateways: the router

`paymentRouterOf({ card: a, pix: b })` joins gateways into one service, bound like any gateway in `services.payments`:

- `charge`, `capture` and `refund` go to the gateway of the payment's method; a method with no route throws `PaymentMethodNotSupported`, and a route whose gateway lacks the capability throws `PaymentCapabilityMissing`;
- `find` asks each gateway in order until one has the payment;
- `subscribe`, `cancel` and `subscriptionCheckout` go to the first gateway that declares them;
- `findSubscription` and `changeSubscription` ask each gateway that declares them, in order, until one has the subscription, and `customerPortal` until one knows the customer;
- a webhook goes to the gateway of its `route` (a method or a gateway name, set on the request); without one, to each gateway that verifies webhooks until one trusts it.

Capabilities are per method. On any gateway, `has(capability, method)` also follows the method's own rules, so `has("capture", "pix")` is `false`. `capabilities` and `has(capability)` say whether any route has one; `has(capability, method)` says whether the route of `method` does, and that is what the kit checks for `capture` and `refund`. A router of card on a gateway that captures and refunds and Pix on one that does neither passes the kit. A route whose gateway does not take its method throws `InvalidPaymentDeclaration` at declaration.

## Webhooks

`verifyWebhook` reads the shape of `@afora/core/adapters`: `{ header(name), body, now? }`, the body byte for byte as received. `paymentWebhookRequestOf(request, route?)` makes one from a web `Request`. A request the gateway does not trust throws `InvalidWebhookSignature`, the exception of `@afora/core` (401), whose `details.reason` says why (`missing_signature`, `malformed_signature`, `expired`, `mismatch`) without the message saying it. The adapters of `std` verify through `verifyWebhook` of `@afora/core/adapters`, with Web Crypto and a constant-time compare.

A valid signature says who sent the event, not that it is about your sales. An endpoint of Stripe can receive events of test mode, and those of every account connected to yours, so the Stripe adapter leaves them out:

- **The mode.** An event of the other mode than the secret key (`sk_live_` or `sk_test_`) gives none. A key that starts in another way does not say its mode, and then the events of both are given, as is an event that has no `livemode`: keep one endpoint, with its own signing secret, for each mode.
- **Connected accounts.** An event with an `account` gives none, unless the adapter is made with `connectedAccounts: true`. Each event of a connected account then has its `account`, and those of your own account have none.

**With `connectedAccounts`, look at `account` before anything else,** in `paid` as in `subscription.started` and every other event. The `reference`, the plan and the amounts of such an event were chosen by that account, so its `reference` can be equal to one of yours. Find the order or the subscription by `account` and `reference` together, and never settle something of your own by an event that has an `account`. Before you act on one, read back what it says, the payment or the subscription, from Stripe in the name of that account (its API takes the header `Stripe-Account`), and compare the amount or the plan with what you expected. `find(id)` and `findSubscription(id)` read your own account only, so that read is a call of your own.

The router and `memoryGateway()` keep the `account` of an event as it is, so a test can sign one with `webhookOf([{ ...event, account: "account_1" }])`.

## Testing

`memoryGateway(options?)` is a gateway in memory for `card` and `pix`, with every capability and no network. `pay(id)` and `fail(id)` move a payment as a payer would, `raise(type, id, change?)` moves a subscription as the provider would and gives its event, `completeCheckout(id)` completes a `subscriptionCheckout`, `webhookOf(events)` signs a webhook its `verifyWebhook` trusts, and `calls()` lists the calls that reached its own code, so a test can check that a refusal made none. It keeps its own limits too: a refund above what it holds as captured is refused by its own code, even when two refunds pass the shared checks at once. `options` choose the `methods`, the `capabilities`, the `customers` that `customerPortal` knows and a `decline` rule.

`paymentGatewayContract({ describe, it, expect }, settings)` is the contract test kit, built on `serviceContract` of `@afora/core/testing`. It runs against any gateway, and tests only what the gateway declares: each method it takes is charged and found; each capability it declares is exercised and its effect read back with `find` (a partial refund kept, a whole refund that makes the payment `refunded`, two whole refunds at once that refund once, a capture and a partial capture that make it `paid`, a stale copy that refunds or captures nothing more, a subscription cancelled and, with `findSubscription`, read back; with `verifyWebhook` too, each event of a subscription, one delivered twice and two out of order; `find` gives the payment of the id asked for), and each it does not declare must throw `PaymentCapabilityMissing`; `capture` and `refund` are checked per method, `capture` for every method that has a capture step (`authorize` gives the intent whose payment `settle` makes authorized, for a method that is not built in); the refusals above are checked for each. `settings` give `create` (a factory that returns the gateway, not a promise), and when the gateway needs them: `settle(gateway, payment)`, how the test environment makes a payment paid, required when the gateway declares `capture` or `refund`; `webhook.request(gateway, { event, timestamp, valid })`, how the provider signs a request (and `timestamped: false` when its signature covers no timestamp); `subscription: { plan, customer }`, required when it declares `subscribe`, `subscriptionCheckout` or `customerPortal`; `completeCheckout(gateway, checkout)`, how the test environment completes a `subscriptionCheckout`, which gives the id of the subscription, so that the kit checks its plan and `reference`; `unexercised`, the declared capabilities a test account cannot exercise (a live sandbox where no payer settles), named on purpose; `intents` for a method that is not built in; `use`, the name of its catalog entry.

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

Both adapters call their provider through `fetch`, and both are **experimental**. Each is promoted to stable when the kit also passes against the provider's test mode or sandbox in a scheduled CI job, not only against fixtures. Until then their options and behavior may change in any release. The job is [Adapters (real services)](https://github.com/afora-framework/core/actions/workflows/adapters-live.yml), weekly and started by hand, once that workflow is on `main`: **neither adapter has run against its service**, and the job of each is skipped, not passed, until a maintainer sets its secrets. Neither adapter retries a call.

**Stripe.** `stripe({ secretKey, webhookSecrets?, tolerance?, connectedAccounts?, apiBase?, fetch? })` is a gateway for `card`. A charge is a Checkout Session: its `url` is the redirect and its id is the payment id. `capture` and `refund` go through the session's PaymentIntent, `subscribe` creates a subscription of a customer to a price, `findSubscription` reads one, `subscriptionCheckout` is a Checkout Session of mode `subscription` whose `reference` (up to 200 characters) goes to the session and to the metadata of the subscription, `customerPortal` is a billing portal session (Stripe calls its link short-lived and does not say until when, so there is no `expiresAt`), and `verifyWebhook`, declared when `webhookSecrets` are given, reads `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `refund.created` and `refund.updated` (one `refunded` event per refund: from `refund.created` when the refund is created `succeeded`, and from `refund.updated` only when `previous_attributes.status` shows it turned `succeeded`; a pending, failed or canceled refund gives none), and those of a subscription. `customer.subscription.created` gives `subscription.started` when it is active; one created incomplete gives it from the `customer.subscription.updated` that says its first payment went through. Any other `updated`, and `paused` and `resumed`, give `subscription.updated`. `invoice.payment_failed` of a subscription gives `subscription.payment_failed`, and `customer.subscription.deleted` gives `subscription.cancelled`. A failed invoice does not hold its subscription, so `verifyWebhook` reads it from Stripe, after the signature is checked: when that call fails, or takes more than 10 seconds, the webhook fails with `PaymentGatewayFailed` and Stripe sends it again. An answer about another subscription fails it too (`InvalidPaymentResponse`), and one the key does not see gives no event. Events of the other mode, and those of connected accounts without `connectedAccounts`, give none: see [Webhooks](#webhooks). For an event of a connected account, the read names that account; `findSubscription(id)` cannot name one, and reads only the account of the key. Stripe's `past_due` and `unpaid` are both `past_due`, the second with `retriesEnded: true`, `trialing` is `active`, and `incomplete_expired`, whose first payment never came, is `cancelled`: it is final. At `unpaid` Stripe's retries are over: no payment comes by itself, so the days of grace must have an end of their own. The period and the subscription of an invoice are read where the API versions since `2025-03-31.basil` put them, and where the earlier ones did. The endpoint must be subscribed to these events at Stripe. A completed subscription checkout also gives `paid`, like any session that was paid, with the id of the session as `paymentId`. `subscriptionCheckout` always sends a quantity, so it is for prices charged by quantity, not for metered ones. Amounts are converted between ISO 4217 minor units and Stripe's own form: ISK and UGX go as a multiple of 100, MGA in whole units, and the three-decimal currencies with a last digit of 0. An amount with no exact form there (10.50 MGA), or a currency Stripe writes in no known form (IQD, LYD and the other non-two-decimal codes outside its tables), is refused with `InvalidPaymentRequest` before any call. A `secretKey` with a line break inside, or another character a header does not take, is refused when the adapter is made, and the error does not hold it. White space at its end is left out. `webhookSecrets` and `tolerance` are checked then too, as `http({ webhooks })` checks its own (`InvalidPaymentDeclaration`). `stripePayments({ secretKey: { env }, webhookSecret?: { env } })` is the same gateway as a catalog builder (`{ "use": "stripe" }` in an `afora.json`), which reads the secrets from the process variables the options name. `packages/payments/tests/stripe-live.test.ts` runs the kit against Stripe's test mode when `STRIPE_SECRET_KEY` is an `sk_test_` key, is skipped without one, and fails on a live key.

The adapter sends no `Stripe-Version`, so the default version of the account applies. It reads the fields of the versions since `2025-03-31.basil` and of those before, which is checked against fixtures and not yet against Stripe. Pinning a version is a condition of its promotion.

**API Pix.** `apiPix({ baseUrl, oauth, key, fetch?, webhook? })` is a gateway for `pix` over the Pix API specification, for any provider that follows it: `PUT /cob/{txid}` for an immediate charge and `PUT /cobv/{txid}` for one with a due date, `GET` of both, refunds by `PUT /pix/{e2eid}/devolucao/{id}`, and the webhook body (`{ "pix": [...] }`). Tokens come from OAuth2 client credentials (`oauth: { clientId, clientSecret, tokenUrl?, scope? }`) and are kept until they expire. A `clientId` or a `clientSecret` with a line break or another control character is refused when the adapter is made. Mutual TLS comes from the `fetch` the application passes, one that presents the client certificate (Bun's `tls` option, an undici `Agent`, a Workers mTLS binding); the package opens no TLS connection of its own. The specification authenticates webhooks by mutual TLS at the server; `webhook` adds a signature check on top (`{ scheme: "hmac-sha256", header, secrets }`, or another scheme of `@afora/core/adapters`), and without it `verifyWebhook` is not declared. The `webhook` options are checked when the adapter is made, with `webhookOptionsIssue` of `@afora/core/adapters`: a misspelled scheme, a missing `header`, a bad `tolerance`, an unknown key or no secret throws `InvalidPaymentDeclaration`.

With Bun, the client certificate of mutual TLS is the `tls` option of `fetch`, with the certificate and its key as PEM:

```ts
import { apiPix } from "@afora/payments/std";

const env = (name: string) => process.env[name] ?? "";

export const pixGateway = () =>
	apiPix({
		baseUrl: env("PIX_BASE_URL"),
		oauth: {
			clientId: env("PIX_CLIENT_ID"),
			clientSecret: env("PIX_CLIENT_SECRET"),
		},
		key: env("PIX_KEY"),
		fetch: (input, init) =>
			fetch(input, {
				...init,
				tls: { cert: env("PIX_CERT"), key: env("PIX_CERT_KEY") },
			}),
	});
```

An immediate charge past its `expiresIn` stays `ATIVA` in the specification, so `find` gives it as `pending` with nothing captured. `packages/payments/tests/api-pix-live.test.ts` runs the kit, without refunds since no payer settles there, a charge and an expired one against a sandbox when `PIX_BASE_URL`, `PIX_CLIENT_ID`, `PIX_CLIENT_SECRET`, `PIX_KEY`, `PIX_CERT` and `PIX_CERT_KEY` are set (`PIX_TOKEN_URL` is optional). A payment needs the sandbox of a provider, and has not been tried.

## Writing a gateway

A gateway is a function that returns `paymentGatewayOf({ name, methods, charge, find, capabilities })`. `charge` gets an intent already checked (and its input parsed) and gives `{ id, status, instructions }`; `find` gives a `Payment` or throws `PaymentNotFound`; `capabilities` holds the optional `capture`, `refund`, `subscribe` with `cancel`, `findSubscription`, `subscriptionCheckout`, `customerPortal`, and `verifyWebhook`, each called only after the shared checks. `paymentGatewayOf` runs captures and refunds of one payment one at a time, but only within one process: the gateway must still let the provider refuse a refund above what is left, so two processes cannot refund the same amount twice. What the gateway throws is an exception of the layer `service` (`PaymentDeclined`, `PaymentNotFound`, `PaymentGatewayFailed`, or one of its own), except `InvalidWebhookSignature` for a webhook it does not trust.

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
| `PaymentNotFound`           | service | No payment, subscription or plan with this id.                                             |
| `PaymentCustomerNotFound`   | service | No customer with this id at the gateway.                                                   |
| `PaymentGatewayFailed`      | service | The gateway could not be reached, or answered with an error not mapped to another.         |
| `InvalidPaymentResponse`    | service | The gateway answered with something the contract does not allow.                           |
| `InvalidBrCode`             | service | A BR Code that is not well formed, or whose CRC16 does not match.                          |
| `InvalidPaymentDeclaration` | service | `paymentMethodOf`, `paymentGatewayOf` or `paymentRouterOf` was given what it cannot use.    |
| `InvalidWebhookSignature`   | output  | From `@afora/core`: a webhook the gateway does not trust.                                  |
