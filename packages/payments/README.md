# @afora/payments

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

Entries: `./std`, `./plans` experimental.

<!-- maturity:end -->

The contract of a payment service for [`@afora/core`](../../README.md), independent of any gateway. A use case charges, captures, refunds, starts and follows subscriptions and reads webhooks through one interface, `PaymentGateway`; the gateway behind it can change, or be replaced by one in memory in tests, without touching the use case. Ways to pay are plugins: `card` and `pix` are built in. The whole guide is in [Payments](../../docs/payments.md).

```bash
bun add @afora/core @afora/payments
# or: npm install @afora/core @afora/payments
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module, so it runs on Bun, Node >= 22, browsers and Workers.

## Example

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { Payments } from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";

class PayOrder extends useCaseOf({
	name: "PayOrder",
	blueprint: blueprintOf((ctx) => ({ order: ctx.string, cents: ctx.integer })),
	response: blueprintOf((ctx) => ({ redirectUrl: ctx.url })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const charge = await payments.charge({
			method: "card",
			amount: { amount: this.input.cents, currency: "BRL" },
			reference: this.input.order,
			input: { returnUrl: `https://shop.example/orders/${this.input.order}` },
		});
		return { redirectUrl: charge.instructions.redirectUrl };
	}
}

// A test runs the flow with no network.
await new PayOrder({ order: "o-1", cents: 1990 }).execute({
	payments: memoryGateway(),
});
```

## What it has

- **`@afora/payments`**: the contract (`PaymentGateway`, `Payment`, `PaymentEvent`), the methods `card` and `pix` and `paymentMethodOf` for others, `paymentGatewayOf` (a gateway from what it implements, with its capabilities declared), `paymentRouterOf` (gateways joined by method), the BR Code helpers and the exceptions of the layer `service`. A refund above what was captured or in another currency, and Pix in a currency other than BRL, are refused before any call; a BR Code whose CRC16 does not match is refused before the payer sees it.
- **`@afora/payments/testing`**: `memoryGateway()`, card and Pix in memory, and `paymentGatewayContract`, the contract test kit every gateway runs. It tests only what a gateway declares.
- **`@afora/payments/plans`** (experimental): the plans of a tenant, its seats, its subscription and what it uses in a month, as [formulas](../../docs/formulas.md): [Plans, seats and meters](../../docs/plans-and-seats.md).
- **`@afora/payments/std`** (experimental): `stripe(...)`, a card gateway over Stripe's HTTP API, with `stripePayments(...)` as a catalog builder; and `apiPix(...)`, a gateway over the Pix API specification for any provider that follows it, with mutual TLS taken from the `fetch` you pass. `verifyWebhook` of `stripe` gives no event for one of the other mode than the secret key. Nor does it for an event of a connected account of Stripe Connect, unless the adapter is made with `connectedAccounts: true`: [the origin of an event](../../docs/payments.md#webhooks). Each is promoted to stable when the kit also passes against the provider's test mode or sandbox in a scheduled CI job. That job is [Adapters (real services)](https://github.com/afora-framework/core/actions/workflows/adapters-live.yml), which starts once the workflow is on `main`; **neither adapter has run against its service**, and each is skipped until a maintainer sets its secrets.

A gateway published as its own package exports a gateway made with `paymentGatewayOf`, runs the kit, and names itself in the `"afora".services` field of its package.json: see [Writing a gateway](../../docs/payments.md#writing-a-gateway).
