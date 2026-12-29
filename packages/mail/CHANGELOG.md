# Changelog

## Unreleased

- `@afora/mail/smtp`, `smtpMail`, is stable. It refuses, when the service is made, an option it does not take, an invalid `from`, a `tls` that is not an object and a `timeout` above 2147483647, and waits at most a second for the answer to `QUIT`. See [Limits](../../docs/mail.md#limits) (#671).

## 27.2.0-beta.7 — 2026-12-28

A candidate of 27.2.0, with no changes since 27.2.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.6 — 2026-12-27

A candidate of 27.2.0, with no changes since 27.2.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

- The catalog entry of `smtpMail` states its `methods`, so `check` verifies the `service` steps that call it (#356).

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

- First release (#330): the contract of a mail service, independent of the way a message is sent, with the checks every service runs before sending (`checkMail`, `mailServiceOf`). `@afora/mail/testing` has `memoryMail()` and the contract test kit `mailContract`, and `@afora/mail/smtp` the experimental `smtpMail`. See [Mail](../../docs/mail.md) and the [root CHANGELOG](../../CHANGELOG.md).
