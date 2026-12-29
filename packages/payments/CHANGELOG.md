# Changelog

## Unreleased

- The kit of the Stripe and API Pix adapters has a weekly run against their services, skipped until its secrets are set. Both stay experimental: see [Ready adapters](../../docs/payments.md#ready-adapters-afora-paymentsstd) (#671).

## 27.2.0-beta.7 — 2026-12-28

A candidate of 27.2.0, with no changes since 27.2.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.6 — 2026-12-27

- `@afora/payments/plans`, experimental: the formulas `planned`, `seated`, `billable` and `metered`, and the use cases `subscribe`, `changePlan`, `manageBilling`, `billingEvent`, `meterUse` and `usageGet`. See [Plans, seats and meters](../../docs/plans-and-seats.md) (#658).
- The use cases of the plans state the keys they read, so an entity that encrypts one is refused when it is declared.
- The capability `changeSubscription` moves a subscription in force to another plan. The Stripe adapter and `memoryGateway` have it, and the contract kit checks it (#658).
- `retriesEnded` of a `Subscription`, optional: `true` on one that is `past_due` when the gateway tries its payment no more. The Stripe adapter gives it for `unpaid`, whose `status` is still `past_due`, and `raise` of `memoryGateway` takes it (#658).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

- `stripe` takes a secret key with white space at its end, and `apiPix` an access token of that kind (SEC-75).
- The catalog entries of the gateways state their `methods`, so `check` verifies the `service` steps that call them (#356).

## 27.2.0-beta.3 — 2026-12-22

### What behaves differently

- `PaymentEvent`, `Subscription["status"]` and `PaymentCapability` have more members, so a `switch` that is exhaustive today stops type checking until it handles them. The Stripe adapter gives `past_due` where it gave `incomplete` for a subscription whose renewal was not paid (#559).
- `PaymentGateway` has the members `findSubscription`, `subscriptionCheckout` and `customerPortal`, which an object written by hand must add. Gateways made by `paymentGatewayOf` and `paymentRouterOf` are not affected (#557, #558, #559).
- `verifyWebhook` of the Stripe adapter leaves out the events of the other mode than the secret key, and those of a connected account unless the adapter has `connectedAccounts: true`, which gives each of them its `account` (SEC-74). See [Webhooks](../../docs/payments.md#webhooks).
- `stripe` and `apiPix` refuse, when they are made, a secret that a header does not take, and the error does not hold it (SEC-75).
- `card` refuses a `returnUrl` or a `cancelUrl` with a username or password, a backslash or a control character, `http:` or `https:` without the two slashes, and `javascript:` and `data:`. Other web addresses and the scheme of an app are taken as before. `subscriptionCheckout` and `customerPortal` take only `https:`, and `http:` for `localhost`, `127.0.0.1` and `[::1]` (#557, #558).
- A Stripe subscription that is `incomplete_expired` is `cancelled`, no longer `incomplete` (#559).
- `subscribe` and `cancel` give `currentPeriodEnd`, `cancelAtPeriodEnd` and `reference` too, when the gateway has them, which a response blueprint of exactly the earlier keys refuses (#559).
- `verifyWebhook` of the Stripe adapter reads the subscription of a failed invoice from Stripe, for 10 seconds at most (#559).

### Added

- The optional capability `subscriptionCheckout`, a page of the gateway where someone subscribes for the first time, the exception `PaymentCustomerNotFound`, and `completeCheckout` of `memoryGateway()` and of the settings of the kit (#557). See [Starting a subscription](../../docs/payments.md#starting-a-subscription).
- The optional capability `customerPortal`, a link to the page where a customer manages the billing, and the option `customers` of `memoryGateway()` (#558). See [Letting customers manage their billing](../../docs/payments.md#letting-customers-manage-their-billing).
- The events `subscription.started`, `subscription.updated` and `subscription.payment_failed`; `currentPeriodEnd`, `cancelAtPeriodEnd` and `reference` of a `Subscription`; the optional capability `findSubscription`; and `raise` of `memoryGateway()` (#559). See [Keeping a copy of a subscription](../../docs/payments.md#keeping-a-copy-of-a-subscription).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

A candidate of 27.2.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

- `verifyWebhook` of the Stripe adapter gives no event for one of the other mode than the secret key (SEC-74). See the [root CHANGELOG](../../CHANGELOG.md).
- `stripe` refuses, when it is made, a secret key that a header does not take, and `apiPix` such an access token; the errors do not hold them (SEC-75).
- A Stripe subscription that is `incomplete_expired` is `cancelled`, no longer `incomplete`.

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

### Added

- First release (#316): the contract of a payment service, independent of any gateway. Payment methods are plugins (`paymentMethodOf`, with `card` and `pix` built in); `paymentGatewayOf` makes a gateway from what it implements and the capabilities it declares, and refuses invalid requests (amounts, currencies, inputs, captures and refunds) before the gateway's own code runs; `paymentRouterOf` joins gateways by method. `@afora/payments/testing` has `memoryGateway()` and the contract test kit `paymentGatewayContract`, and `@afora/payments/std` the experimental Stripe and API Pix adapters. See [Payments](../../docs/payments.md) and the [root CHANGELOG](../../CHANGELOG.md).
