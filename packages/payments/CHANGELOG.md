# Changelog

## Unreleased

### Added

- First release (#316): the contract of a payment service, independent of any gateway. Payment methods are plugins (`paymentMethodOf`, with `card` and `pix` built in); `paymentGatewayOf` makes a gateway from what it implements and the capabilities it declares, and refuses what every gateway must refuse before any call; `paymentRouterOf` joins gateways by method. `@afora/payments/testing` has `memoryGateway()` and the contract test kit `paymentGatewayContract`, and `@afora/payments/std` the experimental Stripe and API Pix adapters. See [Payments](../../docs/payments.md) and the [root CHANGELOG](../../CHANGELOG.md).
