# Changelog

## Unreleased

- `@afora/storage/s3`, stable: `s3Storage`, `s3StorageService` and `S3Credentials`, with their types. `@afora/storage/std` exports the same objects. `uploadUrl` and `stat` stay experimental. See [Limits](../../docs/storage.md#limits) (#485).
- An empty `sessionToken` is no token, and the default endpoint of a `cn-` region is under `.amazonaws.com.cn` (#485).

## 27.2.0-beta.7 — 2026-12-28

- `@afora/storage/images`, experimental: `imageOf`, `imagePlugin` (`ctx.image`), the formula `illustrated`, `imageUrls`, `imageInfoOf`, the port `ImageProcessor` and `InvalidImage`. See [Images](../../docs/images.md) (#678).
- `@afora/storage/images/sharp`: `sharpImageProcessor`, with `sharp` `>=0.33.0 <1` as an optional peer (#678).
- `memoryImageProcessor` and `imageProcessorContract` in `@afora/storage/testing` (#678).

## 27.2.0-beta.6 — 2026-12-27

- `uploadUrl(key, { contentType, bytes, expiresIn? })`, experimental: what a browser needs to send one object straight to the storage, which refuses another size or type, and a second object under the key. `s3Storage` signs it; `memoryStorage` and `localStorage` give `undefined` (#487).
- `stat(key)`, experimental: the size and content type of an object, without reading it on S3 (#487).
- `storageOf` takes both as optional methods of a backend, and `storageContract` checks them (#487).
- Both are optional in `StorageService`, so a storage written by hand keeps type-checking. `storageOf` and the backends of the package give a `StorageWithUploads`, which has them (#487).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

- The catalog entries of `localStorage` and `s3Storage` state their `methods`, so `check` verifies the `service` steps that call them (#356).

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

- First release (#331): the contract of a file storage, independent of any backend. `StorageService` (`put`, `get`, `delete`, `exists`, `url`) under the service `Storage`; `storageOf` makes a storage from a backend and checks every key, body, content type and `expiresIn` before the backend runs; `keyOf` makes a key from the id generator of the runtime and the checked media type. `@afora/storage/testing` has `memoryStorage()` and the contract test kit `storageContract`, and `@afora/storage/std` the experimental `localStorage` and `s3Storage` backends with their catalog builders. See [File storage](../../docs/storage.md) and the [root CHANGELOG](../../CHANGELOG.md).
