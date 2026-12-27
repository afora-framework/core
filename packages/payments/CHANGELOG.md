# Changelog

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
