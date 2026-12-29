# @afora/storage

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

Entries: `./std`, `./images`, `./images/sharp` experimental.

<!-- maturity:end -->

The contract of a file storage for [`@afora/core`](../../README.md), independent of any backend. A use case puts, gets, deletes and links files through one interface, `StorageService`; the backend behind it (memory in tests, a disk in development, S3, R2 or MinIO in production) can change without touching the use case. Every key is checked by the contract before a backend sees it, and `keyOf` makes keys from an id and the media type the input already checked, never from the name the client sent. The whole guide is in [File storage](../../docs/storage.md).

```bash
bun add @afora/core @afora/storage
# or: npm install @afora/core @afora/storage
```

`@afora/core` and `typebox` are peer dependencies, and `sharp` an optional one, for images. No module of the package imports a module of a given runtime when it loads, so it runs on Bun, Node >= 22, browsers and Workers.

## Example

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { keyOf, Storage } from "@afora/storage";
import { memoryStorage } from "@afora/storage/testing";

class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		avatar: ctx.fileOf({
			types: ["image/png", "image/jpeg"],
			maxBytes: 1_000_000,
		}),
	})),
	response: blueprintOf((ctx) => ({ key: ctx.string })),
	dependencies: { storage: Storage },
}) {
	override async execute({ storage = this.dependencies.storage } = {}) {
		const { avatar } = this.input;
		// "avatars/<uuid v7>.png": the client's file name never reaches the key.
		const { key } = await storage.put(keyOf("avatars", avatar.type), avatar, {
			contentType: avatar.type,
		});
		return { key };
	}
}

// A test runs it with no disk and no network.
const avatar = new File([new Uint8Array([0x89, 0x50])], "me.png", {
	type: "image/png",
});
await new UploadAvatar({ avatar }).execute({ storage: memoryStorage() });
```

## What it has

- **`@afora/storage`**: the contract (`StorageService`: `put`, `get`, `delete`, `exists`, `url`, and the experimental `uploadUrl` and `stat`), the service `Storage`, `storageOf` (a storage from what a backend implements, with every key checked first), `keyOf`, `storageKeyIssue`, `getOrThrow`, and the exceptions of the layer `service`. A key with `..`, an absolute path, a backslash or NUL is refused with `InvalidStorageKey` by every backend.
- **`@afora/storage/testing`**: `memoryStorage()` and `storageContract`, the contract test kit every backend runs.
- **`@afora/storage/s3`**: `s3Storage({ bucket, region, credentials, endpoint?, forcePathStyle?, insecure? })`, S3 and compatible services over `fetch`, signed with SigV4 through Web Crypto, with presigned URLs; an `http:` endpoint is accepted only on loopback, or elsewhere with `insecure: true`, which sends everything in the clear. `s3StorageService` is its catalog builder and `S3Credentials` the environment it reads. Stable, except `uploadUrl` and `stat` of the storage, which are experimental. See its [limits](../../docs/storage.md#limits).
- **`@afora/storage/std`**: `localStorage({ directory })` (experimental), files in a directory: every key resolves inside it, a symbolic link that leaves it is refused, and a write goes through a temporary file and a rename. It also exports what `./s3` has, the same objects. `localStorageService` and `s3StorageService` are named in the package's `"afora".services` field. `localStorage` is promoted to stable when the kit passes on Linux, macOS and Windows paths in CI.
- **`@afora/storage/images`** (experimental): an image of an entity, checked before it is stored, rewritten without its metadata and resized into variants by a job after the commit. `@afora/storage/images/sharp` is the processor on `sharp`, an optional peer. See [Images](../../docs/images.md).

The upload of a file from a multipart body to the storage is the recipe [Uploading a file to a storage](../../docs/recipes/file-upload.md). With `s3Storage`, `uploadUrl` signs the upload of one object, of one size and type, that a browser sends [straight to the storage](../../docs/recipes/direct-upload.md).
