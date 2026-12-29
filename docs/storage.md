# File storage

`@afora/storage` is the contract of a file storage, independent of any backend. A use case puts, gets, deletes and links files through one interface, `StorageService`, and the backend behind it (memory in tests, a disk in development, S3, R2 or MinIO in production) can change without touching the use case. The contract checks every key before any backend sees it, and `keyOf` makes keys from an id and the media type the input already checked, never from the name the client sent.

```bash
bun add @afora/core @afora/storage
# or: npm install @afora/core @afora/storage
```

`@afora/core` and `typebox` are peer dependencies. No module of the package imports a module of a given runtime when it loads: the S3 backend signs with Web Crypto over `fetch`, and the local backend reaches `node:fs` through `process.getBuiltinModule` only when it is first used. So the package loads on Bun, Node >= 22, browsers and Workers. It has these entries:

| Entry                    | What it has                                                                                             | Tier         |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ------------ |
| `@afora/storage`         | The contract (`StorageService`, the service `Storage`), `storageOf`, `keyOf`, the exceptions.           | stable       |
| `@afora/storage/testing` | `memoryStorage()` and the contract test kit `storageContract`.                                          | stable       |
| `@afora/storage/s3`      | `s3Storage` (S3 and compatible services), `s3StorageService` and `S3Credentials`.                       | stable       |
| `@afora/storage/std`     | `localStorage` (a directory) with its catalog builder, the catalog of the package, and what `./s3` has. | experimental (what `./s3` has stays stable) |

For the image of an entity, with variants made after the upload, see [Images](images.md).

## A use case that stores a file

`Storage` is the service `serviceOf<StorageService>("storage")`. A use case declares it among its dependencies, the application gives a backend in `services.storage`, and a test gives one in memory:

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { keyOf, Storage } from "@afora/storage";
import { memoryStorage } from "@afora/storage/testing";

class AttachInvoice extends useCaseOf({
	name: "AttachInvoice",
	blueprint: blueprintOf((ctx) => ({
		invoice: ctx.fileOf({ types: ["application/pdf"], maxBytes: 5_000_000 }),
	})),
	response: blueprintOf((ctx) => ({ key: ctx.string })),
	dependencies: { storage: Storage },
}) {
	override async execute({ storage = this.dependencies.storage } = {}) {
		const { invoice } = this.input;
		const { key } = await storage.put(
			keyOf("invoices", invoice.type),
			invoice,
			{
				contentType: invoice.type,
			},
		);
		return { key };
	}
}

// A test runs it with no disk and no network.
const storage = memoryStorage();
const pdf = new File(["%PDF-1.7"], "march.pdf", { type: "application/pdf" });
const { key } = await new AttachInvoice({ invoice: pdf }).execute({ storage });
await storage.get(key); // the file, with type "application/pdf"
```

The whole upload, from a multipart body through a Hono output to the storage, is the recipe [Uploading a file to a storage](recipes/file-upload.md).

## The contract

| Method                             | Gives                                                                                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `put(key, blob, { contentType? })` | `{ key, bytes, contentType }`. Replaces what was under the key. The type is the blob's by default, else `application/octet-stream`.             |
| `get(key)`                         | The object as a `Blob` whose `type` is the content type stored, or `undefined`.                                                                 |
| `delete(key)`                      | Nothing. Deleting a key that holds nothing is not an error.                                                                                     |
| `exists(key)`                      | Whether an object is under the key.                                                                                                             |
| `url(key, { expiresIn? })`         | A URL that reads the object: signed for `expiresIn` seconds (1 to 604800, 900 by default), or public, or `undefined` when the backend has none. |
| `uploadUrl(key, { contentType, bytes, expiresIn? })` | What a client needs to [send one object straight to the storage](#uploads-from-the-browser), or `undefined` when the backend signs none. Experimental. |
| `stat(key)`                        | `{ key, bytes, contentType, contentEncoding? }` of the object, or `undefined`. S3 answers without sending the object; a backend without `stat` reads it. Experimental. |
| `backend`                          | The name of the backend: `"memory"`, `"local"`, `"s3"`, or a backend's own.                                                                     |

`getOrThrow(storage, key)` gives the object or throws `StorageObjectNotFound`, for a use case where a missing file is an error rather than an answer. Nothing in the contract reads a file from a request: the HTTP sinks read it into the input, and the use case passes the checked file to `put`.

Serve files from the URL that `url` gives, on an origin other than the application's. A file a user sent can be an HTML page or a script. Read from the application's own origin, it would run as part of the site.

## Keys

A key is a relative path of safe segments, and the rule is the same for every backend:

- at most 1024 bytes, segments joined by `/`, none empty;
- each segment 1 to 255 letters, digits, `.`, `_` and `-`, not starting with a dot (so never `.` or `..`) and not ending with one;
- no absolute path, no backslash, no colon, no NUL or other control character, no device name of Windows (`CON`, `NUL`, `COM1`...).

A key that breaks the rule is refused with `InvalidStorageKey` by every method, before the backend runs. `storageKeyIssue(key)` says why a value is not a key (or gives `undefined`), and `isStorageKey(key)` is the same as a guard.

`keyOf(prefix, mediaType?)` makes a new key: `<prefix>/<id>.<extension>`. The id comes from the id generator of the runtime, a UUID v7 by default, or the one of `configure({ idGenerator })` or `withRuntime` (see [Runtime](runtime.md)). The extension comes from `mediaType`, the type the input already checked (`file.type` of a `ctx.fileOf` value), through `MEDIA_EXTENSIONS`; a type outside that table gives a key with no extension. The name the client sent is never used: it is the classic way to a path traversal on a disk, and to a file stored as one type and served as another.

```ts
import { keyOf } from "@afora/storage";

keyOf("avatars", "image/png"); // "avatars/01936f0e-8a5c-7b3d-9c41-2f6a8e5d7c10.png"
keyOf("exports", "text/csv; charset=utf-8"); // "exports/<uuid>.csv"
keyOf("raw"); // "raw/<uuid>"
```

## Uploads from the browser

Experimental. `uploadUrl` signs the upload of one object, so that a browser sends it to the storage and not through your application:

```ts
import { keyOf, type StorageWithUploads } from "@afora/storage";

declare const storage: StorageWithUploads; // what storageOf and s3Storage give

const key = keyOf("uploads", "image/png");
const upload = await storage.uploadUrl(key, {
	contentType: "image/png",
	bytes: 48_213,
	expiresIn: 300, // seconds: 1 to 3600, 900 by default
});
// { url, method: "PUT", headers }, for the client: fetch(url, { method, headers, body: file })

const arrived = await storage.stat(key); // later: { key, bytes, contentType }, or undefined
```

The recipe [Uploading from the browser straight to the storage](recipes/direct-upload.md) has the whole of it: the use cases, the browser, the CORS rules of the bucket and the cleanup.

- **A storage may lack the two methods.** They are optional in `StorageService`, the type of the dependency `Storage`, since a storage written by hand before them has neither. In a use case, throw an error of your own when `storage.uploadUrl` or `storage.stat` is `undefined`, as the recipe does. In a use case of steps written in TypeScript, depend on `serviceOf<StorageWithUploads>("storage")`; a call to a method that is not there is an `InvalidUseCaseStep`.
- **Only that object.** The key, the exact size and the content type are signed, so the storage refuses any other. Choose the three on the server.
- **Once.** `If-None-Match: *` is signed too: when the key holds an object, the storage answers 412 and keeps it. So the URL cannot replace what you confirmed, though it may still be valid, and of several uploads at once one is stored. After a `delete` the key is free again, until the URL expires.
- **The URL is a secret** until it expires: whoever has it can send the object. afora writes it in no log, error or span. Do the same, and do not make the use case that answers it [idempotent](idempotency.md), which stores the answer.
- **It expires by the clock of the storage,** when the upload starts. One that began before may end after.
- **The type is what the client said, not what the bytes are.** See [Serving the files](recipes/direct-upload.md#serving-the-files).
- **Some headers are not signed.** A client can add `Content-Encoding`, `Content-Disposition` or `Cache-Control`, which the storage keeps. `stat` tells the first as `contentEncoding`: refuse an object that has one, since `get` would decompress it, to a size you did not check.
- **At most 5 GiB** on S3, the limit of one `PutObject`. There are no uploads in parts.

| Service   | A second upload to the key is refused | How we know |
| --------- | ------------------------------------- | ----------- |
| MinIO     | Yes | Tested in CI, with uploads at once |
| Amazon S3 | Yes | [Its documentation](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html); not run against it |
| R2        | Yes | [Its documentation](https://developers.cloudflare.com/r2/api/s3/api/); not run against it |

For another service, run [`storageContract`](#testing) with `fetchUrls: true` first: one that ignores `If-None-Match` would let the object be replaced.

**A copy in place of an upload.** S3 refuses a request with an `x-amz-*` header its URL did not sign. Some services take it, and `x-amz-copy-source` then stores a copy of another object of the bucket, whose key the client has to know. For an endpoint that is not Amazon's, `headers` therefore has `x-amz-copy-source-if-match`, a condition no object meets: a copy is refused, and an upload is not concerned. List it in the CORS rules of the bucket. Where you can, also keep these uploads in a bucket of their own.

**Tags and dates of an upload.** On such a service (MinIO is one), the client can also set the tags, the storage class and the modification date of its own object. Let no lifecycle rule or policy of that bucket rely on tags or on age: the recipe reads the date of its row instead. A proxy in front of the storage can drop the `x-amz-*` headers that `headers` does not have.

## The backends

`memoryStorage()`, in `@afora/storage/testing`, keeps objects in a `Map` of its own: each call makes an empty one, `get` gives a copy, `keys()` lists what it holds, and `url` and `uploadUrl` give `undefined`.

`s3Storage`, in `@afora/storage/s3`, is **stable**: `storageContract` passes against a real S3-compatible server (MinIO) in a CI job of its own, `storage-s3` in `.github/workflows/ci.yml`. `@afora/storage/std` exports the same objects, so an import from there keeps working. The `uploadUrl` and `stat` of the storage it gives stay **experimental**. See [Limits](#limits).

`localStorage`, in `@afora/storage/std`, is **experimental**: its options and behavior may change in any release until `storageContract` passes on Linux, macOS and Windows paths in CI.

**Local directory.** `localStorage({ directory })` stores each object as a file under `directory`, made when missing. It reaches `node:fs` through `process.getBuiltinModule`, so it needs Bun or Node 22.3 or later, and throws `StorageTransportFailed` on first use where there is none (a browser, a Worker). Each segment of the key becomes a directory, walked one at a time: a symbolic link whose real path stays inside `directory` is followed, and one that leads outside is refused with `InvalidStorageKey`, for every method. A write goes to a temporary file in the same directory, is synced, then renamed over the key, so a reader sees the old file or the new one, never half of one. Keys keep their case on every disk: each upper-case letter of a segment is written as `_` and the letter in lower case, and `_` as `__` (`My_File.png` is the file `_my___file.png`), so `A.png` and `a.png` are two files on macOS and Windows too, and a segment that grows past 255 characters this way is refused with `InvalidStorageKey`. The content type is kept in `.afora-meta` inside `directory`, a name no key can have; a `.afora-meta` that is a symbolic link or not a directory makes `put` throw `StorageTransportFailed`. A key below a file (`a/b` when `a` is a file) is refused, and a key that is a directory holds no object. `url` and `uploadUrl` give `undefined`. A failure of the disk throws `StorageTransportFailed` with the error code (`EACCES`, `ENOSPC`), not the message, which would carry paths. It suits development and a single server; a directory shared by several processes gets no lock beyond the atomic rename. The checks of symbolic links guard against links already in `directory`, not against a process that can write there and swaps a directory for a link between the check and the open: `node:fs` has no `openat`, so keep `directory` writable only by the application.

**S3 and compatible services.** `s3Storage({ bucket, region, credentials, endpoint?, forcePathStyle?, fetch?, insecure? })` speaks the REST API of S3 over `fetch`, signing each request with AWS Signature Version 4 through Web Crypto, with no SDK. `put` is a `PutObject` whose body is signed by its SHA-256, `get` a `GetObject` (`NoSuchKey` gives `undefined`, `NoSuchBucket` throws), `exists` a `HeadObject`, `delete` a `DeleteObject`, `url` a presigned `GetObject` URL valid for `expiresIn` seconds, `uploadUrl` a [presigned `PutObject`](#uploads-from-the-browser), and `stat` a `HeadObject`. `endpoint` is the origin of the service (`https://s3.<region>.amazonaws.com` by default, and `.amazonaws.com.cn` for a `cn-` region; `https://<account>.r2.cloudflarestorage.com` with `region: "auto"` for R2; `http://localhost:9000` for MinIO). An `http:` endpoint is accepted only on loopback (`localhost`, `127.0.0.0/8`, `::1`); elsewhere it throws `InvalidStorageDeclaration` unless `insecure: true` is passed. That option is dangerous: the bodies, the session token and the presigned URLs then travel in the clear, so keep it to a server on a network you control, such as a test container. `forcePathStyle: true` puts the bucket in the path rather than the host, as MinIO needs; a bucket with a dot goes in the path over https anyway, since `my.bucket.s3.amazonaws.com` does not match the certificate of S3. `credentials` is `{ accessKeyId, secretAccessKey, sessionToken? }`, or a function that gives them for each request, for credentials that rotate. Any other answer throws `StorageTransportFailed` with the HTTP status and the S3 error code (`AccessDenied`, `SignatureDoesNotMatch`), never the message. Give the credentials `s3:ListBucket` on the bucket besides the object actions: without it, S3 answers a missing key with 403 rather than 404, and `get`, `stat` and `exists` throw instead of giving `undefined` and `false`. A `get` reads the whole object into memory. A bucket name S3 would refuse, a region that is not one, or an endpoint that is not an http(s) origin throws `InvalidStorageDeclaration` when the backend is made.

The signer is checked against the public SigV4 test vectors of AWS and the S3 examples of its documentation (`packages/storage/tests/sigv4.test.ts`), and the backend against exchanges written from the S3 API reference and a fake S3 that checks every signature. `packages/storage/tests/s3-integration.test.ts` runs the kit against a real server, presigned URLs included, when `STORAGE_INTEGRATION=1`, and is skipped without it.

**In an `afora.json`.** Each backend has a catalog builder made with `serviceFactoryOf`, listed in the `"afora".services` field of the package: `localStorageService({ directory })` is `{ "use": "localStorage", "options": { "directory": "uploads" } }`, and `s3StorageService({ bucket, region, endpoint?, forcePathStyle?, insecure? })` is `{ "use": "s3Storage", "options": { "bucket": "avatars", "region": "us-east-1" } }`. The options are public, so the S3 credentials are not among them: they are read through the scope from `S3Credentials`, an environment of `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and the optional `AWS_SESSION_TOKEN`.

```json afora:services
{
	"storage": {
		"use": "s3Storage",
		"options": { "bucket": "avatars", "region": "us-east-1" }
	}
}
```

## Limits

- **`s3Storage` runs in CI against MinIO only.** It has not been run against Amazon S3 or R2: run [`storageContract`](#testing) with `fetchUrls: true` against yours.
- **`uploadUrl` and `stat` are experimental,** though the storage that `s3Storage` and `s3StorageService` give has them and their type, `StorageWithUploads`, has them as members. The stable contract of `@afora/storage/s3` leaves them out, with `SignedUpload`, `UploadUrlOptions` and `ObjectStat`. `check` tells a `service` step of an `afora.json` that calls either on an `s3Storage`, as the part [`storage-uploads`](afora-json.md#experimental-parts).
- **At most 5 GiB in one `put` or upload,** the limit of one `PutObject`. There are no uploads in parts.
- **`put` and `get` hold the whole body in memory.** There are no streams and no reads by range.
- **A bucket that does not exist reads as a missing object to `exists` and `stat`:** they give `false` and `undefined`, since the answer to a `HEAD` has no body to say which is missing. `get`, `put` and `delete` throw `StorageTransportFailed`. Check a new bucket name with a `put`.
- **`s3StorageService` takes credentials from `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` only:** not from the role of an instance, a task or a web identity. With a role, use `s3Storage` and a `credentials` function.
- **No bucket operations.** The bucket, its rules and its policies are made outside afora.

## Testing

`storageContract({ describe, it, expect }, settings)` is the contract test kit, built on `serviceContract` of `@afora/core/testing`, so the shared service checks run too (a new value per call, nothing leaks between two, errors of the layer `service`). It checks that what is put comes back byte for byte (every byte value, and an empty object) with its content type, that `put` replaces, that keys differing only in case or by `_` are different objects, that `exists` and `delete` agree with `get`, and that a missing key is `undefined` and `StorageObjectNotFound` through `getOrThrow`. It also checks that a key of `keyOf` works, that `url` gives `undefined` or an absolute http(s) URL and refuses an `expiresIn` out of range, that a body that is not a `Blob` or a content type with CR or LF is refused, and that every key of `UNSAFE_KEYS` is refused with `InvalidStorageKey` by each method. Each case writes under a prefix of its own and deletes what it wrote, so it can run against a shared bucket. `settings` give `create`, and when needed `use` (the name of its catalog entry), `fetchUrls: true` (against a real server: read each URL with `fetch` and compare the bytes, and send to each URL of `uploadUrl` a body of another size, of another type, the right one and a second one) and `scope`.

```ts
import { describe, expect, it } from "bun:test";
import { memoryStorage, storageContract } from "@afora/storage/testing";

storageContract(
	{ describe, it, expect },
	{ name: "memory", create: memoryStorage },
);
```

## Writing a backend

A backend is what `storageOf({ name, put, get, delete, exists, url?, uploadUrl?, stat? })` takes. Every key it gets was already checked, every body is a `Blob` and every content type a media type, so the backend only stores. `put(key, blob, contentType)` stores; `get(key)` gives a `Blob` with the content type as `type`, or `undefined`; `delete` and `exists` are what they say; `url(key, expiresIn)`, when the backend has URLs, gives one. `uploadUrl(key, { contentType, bytes, expiresIn })` and `stat(key)` are optional too (experimental): give the first only when the storage itself refuses another size or type and a key that holds an object. An error it throws that is not an afora `Exception` becomes `StorageTransportFailed`, with the error's `code` or name as `detail`, never its message.

```ts
import { storageOf } from "@afora/storage";

export const mapStorage = () => {
	const objects = new Map<string, Blob>();
	return storageOf({
		name: "map",
		async put(key, blob, contentType) {
			objects.set(
				key,
				new Blob([await blob.arrayBuffer()], { type: contentType }),
			);
		},
		async get(key) {
			return objects.get(key);
		},
		async delete(key) {
			objects.delete(key);
		},
		async exists(key) {
			return objects.has(key);
		},
	});
};
```

A backend published as a package runs `storageContract` in its tests and names its catalog builder in the `"afora".services` field of its package.json, as [Writing a package](writing-a-package.md) describes. `packages/storage/tests/fictional.test.ts` writes a backend from the public entries alone, unlike the backends of the package, and it passes the same kit.

## Exceptions

| Exception                   | Layer   | When                                                                                                                              |
| --------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `InvalidStorageKey`         | service | A key that is not a relative path of safe segments, or one that leaves the directory through a symbolic link; `details.reason`.   |
| `StorageObjectNotFound`     | service | `getOrThrow` found nothing under the key; `details.key`.                                                                          |
| `StorageTransportFailed`    | service | The backend failed: a disk error, a server that could not be reached or answered an error; `details.backend`, `status`, `detail`. |
| `InvalidStorageRequest`     | service | A body that is not a `Blob`, a content type that is not a media type, an `expiresIn` out of 1..604800 (1..3600 for `uploadUrl`), a size that cannot be signed. |
| `InvalidStorageDeclaration` | service | `storageOf`, `localStorage` or `s3Storage` was given what it cannot use.                                                          |
