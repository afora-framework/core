# Uploading a file to a storage

You want an endpoint that takes an image in a `multipart/form-data` body, checks it, puts it in a storage (memory in tests, a disk in development, S3 or R2 in production) and answers where it went, without the use case knowing which storage it is.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { keyOf, Storage, type StorageService } from "@afora/storage";

class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		avatar: ctx.fileOf({
			types: ["image/png", "image/jpeg"],
			maxBytes: 1_000_000,
		}),
	})),
	response: blueprintOf((ctx) => ({
		key: ctx.string,
		bytes: ctx.integer,
		url: ctx.optional.url,
	})),
	route: { method: "post", path: "/avatars" },
	dependencies: { storage: Storage },
}) {
	override async execute() {
		const { avatar } = this.input;
		const { storage } = this.dependencies;
		// A new id and the extension of the type fileOf checked: never the client's file name.
		const key = keyOf("avatars", avatar.type);
		const stored = await storage.put(key, avatar, { contentType: avatar.type });
		const url = await storage.url(key, { expiresIn: 3600 }); // undefined in memory
		return { key, bytes: stored.bytes, url }; // what was made of the file, not the file
	}
}

const Avatars = commandOf({
	name: "Avatars",
	useCases: { uploadAvatar: UploadAvatar },
});
const Api = outputOf({ name: "Api", commands: [Avatars], pipe: [hono({})] });

export const appWith = (storage: StorageService) =>
	applicationOf({
		name: "avatars",
		useCases: { UploadAvatar },
		commands: { Avatars },
		outputs: { Api },
		services: { storage: () => storage },
	});
```

`ctx.fileOf({ types, maxBytes })` makes `avatar` a file of the input. Every HTTP sink reads it from a multipart body, checks its type and size against the declaration, and checks that a file declared as a PNG or JPEG starts with the bytes of one; anything else is a 400 with an issue at `avatar`, before `execute` runs. The OpenAPI document describes the body as a form.

The storage is the service `Storage` of [`@afora/storage`](../storage.md): the use case declares it, and the application gives a backend in `services`. Three things the package takes care of:

- **The key.** `keyOf("avatars", avatar.type)` makes `avatars/<uuid>.png`: the id comes from the id generator of the runtime, and the extension from the type `fileOf` already checked. The name the client sent (`../../me.png`, `invoice.pdf.exe`) never reaches the key, so it cannot climb out of a directory or pass for another type.
- **The type stored.** `put` stores `avatar.type`, the checked type, and `get` gives it back as the blob's `type`.
- **Unsafe keys.** A key with `..`, an absolute path, a backslash or NUL is refused with `InvalidStorageKey` by every backend, before the backend runs.

In a test, give the storage in memory: `appWith(memoryStorage())`, with `memoryStorage` from `@afora/storage/testing`, then read the file back with `storage.get(key)`. In the application, choose the backend in `services`:

```ts
import { localStorage, s3StorageService } from "@afora/storage/std";

// Development: files under ./uploads, never served by the application.
const development = { storage: () => localStorage({ directory: "uploads" }) };
// Production: a bucket, with the credentials read from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.
const production = {
	storage: s3StorageService({ bucket: "avatars", region: "us-east-1" }),
};
```

Both backends are experimental for now; see [File storage](../storage.md#the-backends) for what each does and when it is promoted. `url` gives a signed URL on S3 (valid for `expiresIn` seconds) and `undefined` in memory and on a disk. Serve files from that URL, on an origin other than the application's, so a file a user sent is never read as a page of your site.

Two more things to know. An entity cannot hold a file (`EntityHoldsFile`): store the key on the entity, and the response gives what was made of the file, since a `Blob` serializes as `{}`. And the size of the whole body is the server's limit to set (Fastify's `bodyLimit`, a limit in front of Hono or Express); `maxBytes` checks each file once it is read.

For large files, or a platform that limits the body of a request, the browser can send [straight to the storage](direct-upload.md).

More: [File storage](../storage.md), [Files](../std-properties.md#files), [Outputs](../outputs.md) (how a multipart body is read), [Services](../use-cases.md#services), [Troubleshooting](../troubleshooting.md#uploads-415-413-invalidfilecontent).
