# Changelog

## 27.2.0-beta.7 — 2026-12-28

The first version, experimental: `notificationOf` and the memory channels of `@afora/notifications/testing`. No template reads a sensitive key. The formula `notificationPreferences` keeps what each receiver chose, and `@afora/notifications/mail` sends by e-mail over `@afora/mail`. `notifierOf` sends by the outbox, one job for each person and channel, and the formula `inbox` is a box in the application with live queries.

- `./web-push`: a push channel with Web Crypto only (RFC 8291 and VAPID), held to the hosts of push services, and the formula `pushSubscriptions` for the devices of each owner. Devices are reached five at a time within 30 seconds, and the newest 20 of an owner are the ones kept.
- `preferenceSet` refuses a notice with `mutable: false`, a channel the notice does not have and a name no notice reading the preferences has. `notifierOf` refuses a notice with `inApp` and no `inbox`, and one that can be turned off and is not in the list of its preferences.
- The box is changed by `patch`, so a read and an archive made at once both count: its repository takes that action.
