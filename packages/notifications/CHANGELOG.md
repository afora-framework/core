# Changelog

## Unreleased

The first version, experimental: `notificationOf` and the memory channels of `@afora/notifications/testing`. No template reads a sensitive key. The formula `notificationPreferences` keeps what each receiver chose, and `@afora/notifications/mail` sends by e-mail over `@afora/mail`. `notifierOf` sends by the outbox, one job for each person and channel, and the formula `inbox` is a box in the application with live queries.

- `./web-push`: a push channel with Web Crypto only (RFC 8291 and VAPID), held to the hosts of push services, and the formula `pushSubscriptions` for the devices of each owner. Devices are reached five at a time within 30 seconds, and the newest 20 of an owner are the ones kept.
