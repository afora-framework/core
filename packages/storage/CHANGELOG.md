# Changelog

## Unreleased

- `keyOf` gives `audio/mp4` keys the `.m4a` extension and `audio/flac` keys the `.flac` extension; both types were missing from `MEDIA_EXTENSIONS`, so their keys had no extension (#955).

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

- First release (#331): the contract of a file storage, independent of any backend. `StorageService` (`put`, `get`, `delete`, `exists`, `url`) under the service `Storage`; `storageOf` makes a storage from a backend and checks every key, body, content type and `expiresIn` before the backend runs; `keyOf` makes a key from the id generator of the runtime and the checked media type. `@afora/storage/testing` has `memoryStorage()` and the contract test kit `storageContract`, and `@afora/storage/std` the experimental `localStorage` and `s3Storage` backends with their catalog builders. See [File storage](../../docs/storage.md) and the [root CHANGELOG](../../CHANGELOG.md).
