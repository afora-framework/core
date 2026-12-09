# Changelog

## 27.1.0-beta.2 — 2026-12-09

### Added

- First release (#312): `controllerOf({ client, bindings })` binds use-case contracts to views. It holds the state of each binding, typed from its contract (`idle`, `pending`, `success`, `failure`), and calls it through a client made by `clientOf`. The view host interface `ViewHost` and `mount(controller, host)` are in `@afora/mvc/experimental`, and `@afora/mvc/testing` has the reference `memoryViewHost()` and the contract test `viewHostContract`. See the [root CHANGELOG](../../CHANGELOG.md).
