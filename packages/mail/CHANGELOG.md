# Changelog

## 27.1.0-beta.4 — 2026-12-14

### Added

- First release (#330): the contract of a mail service, independent of the way a message is sent, with the checks every service runs before sending (`checkMail`, `mailServiceOf`). `@afora/mail/testing` has `memoryMail()` and the contract test kit `mailContract`, and `@afora/mail/smtp` the experimental `smtpMail`. See [Mail](../../docs/mail.md) and the [root CHANGELOG](../../CHANGELOG.md).
