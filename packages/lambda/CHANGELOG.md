# Changelog

## Unreleased

- The message of `UnsupportedLambdaEvent` names `lambdaQueueHandler` of `@afora/lambda/queue` (#893).
- `lambdaQueueHandler` and its types are in an entry of their own, `@afora/lambda/queue`, and `@afora/lambda` no longer exports them. Migration: import them from `@afora/lambda/queue` (#680).
- The package stays experimental. The README lists what each entry takes to be stable (#680).

## 27.2.0-beta.7 — 2026-12-28

- A use case that answers in parts gives its response alone (#675).

## 27.2.0-beta.6 — 2026-12-27

- A response of `text/event-stream` is answered with a 501 problem, `StreamNotSupported`, in place of holding the invocation until it times out (#674).
- `lambdaQueueHandler` runs a batch of Amazon SQS and answers with the messages that failed, so that only those are delivered again. It answers before the invocation ends, with those not started or still running among them (#489).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.3 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

A candidate of 27.2.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

A candidate of 27.1.0, with no changes since 27.1.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

### Added

- First release (#332), experimental: `lambdaHandler(app, { start?, requestId?, maxBodyBytes? })` runs any `fetch`-style app (the Hono app an `@afora/hono` output builds) on AWS Lambda behind API Gateway REST (payload 1.0), an HTTP API (payload 2.0), a function URL or an Application Load Balancer, detected from the event. `lambdaOf(scope.native)` gives a factory of services the event and the context of the invocation. See [Running on AWS Lambda](../../docs/recipes/lambda.md) and the [root CHANGELOG](../../CHANGELOG.md). The tests replay 20 events recorded from a real deploy on the four sources (`tests/fixtures/real`, made anonymous by `scripts/anonymize-events.ts`).
