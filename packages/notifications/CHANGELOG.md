# Changelog

## Unreleased

The first version, experimental: `notificationOf` and the memory channels of `@afora/notifications/testing`. No template reads a sensitive key. The formula `notificationPreferences` keeps what each receiver chose, and `@afora/notifications/mail` sends by e-mail over `@afora/mail`. `notifierOf` sends by the outbox, one job for each person and channel, and the formula `inbox` is a box in the application with live queries.
