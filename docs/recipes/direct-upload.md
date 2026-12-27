# Uploading from the browser straight to the storage

You want a browser to send a photo or a video to your bucket without it passing through your application. The application would hold the whole file in memory, and some platforms limit a request: AWS Lambda takes about 6 MB.

For small files, [the upload through the application](file-upload.md) is simpler, and it checks the first bytes of a PNG or a JPEG, which this one does not.

There are three calls:

1. `POST /uploads` with the type and the size. The server makes the key, signs a URL for that one object and stores a pending row.
2. The browser sends the file to the URL.
3. `POST /uploads/{id}/confirm`. The server asks the storage what arrived, and accepts it or not.

A schedule removes the uploads nobody confirmed.

## The server

`uploadUrl` and `stat` of [`@afora/storage`](../storage.md#uploads-from-the-browser), the deliveries and the schedules are experimental.

```ts
import {
	applicationOf,
	blueprintOf,
	CreatedAt,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { hono } from "@afora/hono";
import { keyOf, Storage, type StorageService } from "@afora/storage";

const HOUR = 3_600_000;
const ABANDONED_AFTER = 24 * HOUR; // a URL lives an hour at most, and a slow upload may end after it

// One row per upload: who asked, and the only key, type and size it may have
export class Upload extends entityOf(
	blueprintOf((ctx) => ({
		ownerId: ctx.string,
		key: ctx.string,
		contentType: ctx.string,
		bytes: ctx.integer,
		status: ctx.enumOf(["pending", "ready", "removing"]),
	})),
	{ change: ["status"] },
) {}

// For the calls of a user: the owner is the caller, never one the input names
const MyUploads = repositoryOf({
	entity: Upload,
	actions: ["create", "findById", "patch"],
	scope: { key: "ownerId", context: "userId" },
});

// For the cleanup, which runs as nobody
const AllUploads = repositoryOf({
	entity: Upload,
	actions: ["findMany", "patch", "delete"],
	indexes: { byStatus: { where: ["status"], orderBy: "createdAt" } },
});

const UploadNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UploadNotFound",
	message: "There is no such upload.",
});
const UploadNotArrived = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UploadNotArrived",
	message: "The file has not arrived as it was announced.",
});
const DirectUploadUnavailable = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "DirectUploadUnavailable",
	message: "This storage takes no upload from a browser.",
});

const Caller = blueprintOf((ctx) => ({ userId: ctx.string }));
const access = { context: { userId: "subject" } } as const; // from the token

export class RequestUpload extends useCaseOf({
	name: "RequestUpload",
	blueprint: blueprintOf((ctx) => ({
		contentType: ctx.enumOf(["image/png", "image/jpeg", "video/mp4"]),
		bytes: ctx.integer({ min: 1, max: 200_000_000 }),
	})),
	response: blueprintOf((ctx) => ({
		id: ctx.id,
		url: ctx.string,
		method: ctx.string,
		headers: ctx.json,
	})),
	context: Caller,
	access,
	route: { method: "post", path: "/uploads", status: 201 },
	dependencies: { uploads: MyUploads, storage: Storage },
}) {
	override async execute({ uploads, storage } = this.dependencies) {
		if (storage.uploadUrl === undefined) {
			throw new DirectUploadUnavailable({ source: "RequestUpload" });
		}
		const { contentType, bytes } = this.input;
		const key = keyOf("uploads", contentType); // a new key: the caller chooses none
		const signed = await storage.uploadUrl(key, { contentType, bytes });
		if (signed === undefined) {
			throw new DirectUploadUnavailable({ source: "RequestUpload" });
		}
		const { id } = await uploads.create({
			ownerId: this.context.userId,
			key,
			contentType,
			bytes,
			status: "pending",
		});
		return { id, ...signed, headers: { ...signed.headers } };
	}
}

export class ConfirmUpload extends useCaseOf({
	name: "ConfirmUpload",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf((ctx) => ({ id: ctx.id, bytes: ctx.integer })),
	context: Caller,
	access,
	route: { method: "post", path: "/uploads/{id}/confirm" },
	dependencies: { uploads: MyUploads, storage: Storage },
}) {
	override async execute({ uploads, storage } = this.dependencies) {
		if (storage.stat === undefined) {
			throw new DirectUploadUnavailable({ source: "ConfirmUpload" });
		}
		const { id } = this.input;
		const upload = await uploads.findById(id); // only one of the caller
		if (upload === undefined || upload.status === "removing") {
			throw new UploadNotFound({ source: "ConfirmUpload" });
		}
		const { key, bytes, contentType } = upload;
		if (upload.status === "ready") return { id, bytes }; // confirmed twice

		const found = await storage.stat(key);
		if (
			found?.bytes !== bytes ||
			found.contentType !== contentType ||
			found.contentEncoding !== undefined // added by the client, and not signed
		) {
			throw new UploadNotArrived({ source: "ConfirmUpload" });
		}
		// The cleanup may have taken the row since: one of the two gets it
		const ready = await uploads.patch(
			id,
			{ status: "ready" },
			{ where: { status: { in: ["pending", "ready"] } } },
		);
		if (ready === undefined) {
			throw new UploadNotFound({ source: "ConfirmUpload" });
		}
		return { id, bytes };
	}
}

export class RemoveAbandonedUploads extends useCaseOf({
	name: "RemoveAbandonedUploads",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ removed: ctx.integer })),
	dependencies: { uploads: AllUploads, storage: Storage },
}) {
	override async execute({ uploads, storage } = this.dependencies) {
		const now = Date.parse(CreatedAt.now().value);
		const before = new Date(now - ABANDONED_AFTER).toISOString();
		let removed = 0;
		for (const status of ["removing", "pending"] as const) {
			const abandoned = await uploads.findMany({
				where: { status, createdAt: { lt: before } },
				orderBy: [{ key: "createdAt" }],
				limit: 100, // the next tick takes the others
			});
			for (const { id, key } of abandoned) {
				const taken = await uploads.patch(
					id,
					{ status: "removing" },
					{ where: { status } },
				);
				if (taken === undefined) continue; // confirmed meanwhile
				await storage.delete(key);
				await uploads.delete(id); // last: a failure above is tried again
				removed++;
			}
		}
		return { removed };
	}
}

const Uploads = commandOf({
	name: "Uploads",
	useCases: { request: RequestUpload, confirm: ConfirmUpload },
	context: Caller,
});
const Deliveries = deliveriesOf();

export const appWith = (storage: StorageService) =>
	applicationOf({
		name: "uploads",
		entities: { Upload, Delivery },
		repositories: { MyUploads, AllUploads, Deliveries },
		useCases: { RemoveAbandonedUploads },
		commands: { Uploads },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Uploads],
				statuses: {
					UploadNotFound: 404,
					UploadNotArrived: 409,
					DirectUploadUnavailable: 501,
				},
				pipe: [hono({ auth: { jwt: { secret: { env: "JWT_SECRET" } } } })],
			}),
		},
		services: { storage: () => storage },
		provider: inMemoryProvider(), // any provider
		delivery: { repository: Deliveries },
		jobs: { cleanup: { run: RemoveAbandonedUploads } },
		schedules: { hourly: { job: "cleanup", every: { hours: 1 }, input: {} } },
	});
```

- **The server decides everything.** The caller names a type of the list and a size under the limit. The key is new, and the row belongs to who asked: another user who confirms it gets a 404.
- **The storage refuses the rest.** Another type or size, a URL that expired, and a second object under the same key are refused by the storage itself, which is tested on MinIO ([what is known of S3 and R2](../storage.md#uploads-from-the-browser)). What was confirmed cannot be replaced, though the URL may still be valid.
- **Two confirmations at once** give the same answer. A confirmation and the cleanup at once: one of them gets the row.
- **Mind how much one user may ask for.** Give `RequestUpload` [`limits`](../auth.md#limiting-calls).

Run the deliveries, or nothing is ever cleaned: `app.deliveries.start()` in a process that stays up, or `app.deliveries.drain()` from a cron ([Schedules](../schedules.md#running)).

## The browser

```ts
/** What `POST /uploads` answers. */
interface Requested {
	id: string;
	url: string;
	method: string;
	headers: Record<string, string>;
}

/** Sends a file straight to the storage. Gives the id of the upload. */
export async function upload(
	file: File,
	api: string,
	token: string,
): Promise<string> {
	const call = async <Answer>(path: string, body = {}): Promise<Answer> => {
		const response = await fetch(`${api}${path}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`${path}: ${response.status}`);
		return (await response.json()) as Answer;
	};

	const { id, url, method, headers } = await call<Requested>("/uploads", {
		contentType: file.type,
		bytes: file.size,
	});
	// To another origin: no token of yours, no cookie, only the signed headers
	const sent = await fetch(url, {
		method,
		headers,
		body: file,
		credentials: "omit",
	});
	// 412: a first try arrived and its answer was lost. The confirmation tells
	if (!sent.ok && sent.status !== 412) {
		throw new Error(`The storage answered ${sent.status}`);
	}
	await call(`/uploads/${id}/confirm`);
	return id;
}
```

Send the `headers` as they came: they are signed. `Content-Length` is signed too, and the browser sets it from the file. A `file.type` can be empty, or a type your list does not have: the first call then answers 400.

`fetch` does not tell the progress of an upload. For a bar, use `XMLHttpRequest`, with `open(method, url)`, a `setRequestHeader` for each header, and `send(file)`.

## The bucket

The browser asks the bucket before it sends to another origin, so the bucket needs a CORS rule. This is the format of S3, and of the settings of a bucket in the dashboard of R2:

```json
[
	{
		"AllowedOrigins": ["https://app.example.com"],
		"AllowedMethods": ["PUT"],
		"AllowedHeaders": [
			"content-type",
			"if-none-match",
			"x-amz-copy-source-if-match"
		],
		"MaxAgeSeconds": 3600
	}
]
```

The third header is sent only to a storage that is not Amazon's ([why](../storage.md#uploads-from-the-browser)). MinIO answers every origin unless you configure it.

The credentials need `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:ListBucket`, on this bucket alone. Without the last one, a file that has not arrived is an error rather than a 409.

## Serving the files

**The type is what the client said, not what the bytes are.** A file announced as `image/png` can hold HTML, a script or anything else, and afora does not look. So, before others open it:

- **Serve it from another domain,** never the one of your application, so that a page in it reads none of your cookies. `storage.url(key)` does.
- **Answer with `X-Content-Type-Options: nosniff`,** so that a browser does not guess another type, and with `Content-Disposition: attachment` for what is only downloaded. S3 adds neither by itself: set them in the CDN in front of the bucket. The client may have stored a `Content-Disposition` or a `Cache-Control` of its own, which are not signed, so let the CDN replace them.
- **Read the bytes when it matters:** make the image again, or scan the file, in a [job](../jobs.md) that the confirmation enqueues.

## In afora.json

Asking and confirming can be written in steps, with [`service` steps](../afora-json.md#calling-a-service-from-a-step). The key is made by a function of yours, and the cleanup stays in code, as steps do not compute a date.

<details>
<summary>The two use cases in an <code>afora.json</code></summary>

`new-key.ts`, beside the `domain` directory:

<!-- docs:code file: src/new-key.ts -->
```ts
import { keyOf } from "@afora/storage";

export const newKey = (contentType: string) => keyOf("uploads", contentType);
```

<!-- docs:code generate -->
```json afora
{
	"version": 1,
	"name": "uploads",
	"output": { "dir": "src/domain" },
	"provider": "inMemory",
	"services": {
		"storage": {
			"use": "s3Storage",
			"options": { "bucket": "uploads", "region": "us-east-1" }
		}
	},
	"entities": {
		"Upload": {
			"fields": {
				"ownerId": "string",
				"key": "string",
				"contentType": "string",
				"bytes": "integer",
				"status": { "enum": ["pending", "ready", "removing"] }
			},
			"change": ["status"]
		}
	},
	"repositories": {
		"MyUploads": {
			"entity": "Upload",
			"actions": ["create", "findById", "patch"],
			"scope": { "key": "ownerId", "context": "userId" }
		}
	},
	"exceptions": {
		"UploadNotFound": {
			"layer": "use-case",
			"message": "There is no such upload.",
			"status": 404
		},
		"UploadNotArrived": {
			"layer": "use-case",
			"message": "The file has not arrived as it was announced.",
			"status": 409
		},
		"DirectUploadUnavailable": {
			"layer": "use-case",
			"message": "This storage takes no upload from a browser.",
			"status": 501
		}
	},
	"useCases": {
		"RequestUpload": {
			"route": { "method": "post", "path": "/uploads", "status": 201 },
			"access": { "context": { "userId": "subject" } },
			"context": { "fields": { "userId": "string" } },
			"input": {
				"fields": {
					"contentType": { "enum": ["image/png", "image/jpeg", "video/mp4"] },
					"bytes": {
						"type": "integer",
						"with": { "min": 1, "max": 200000000 }
					}
				}
			},
			"response": {
				"fields": {
					"id": "id",
					"url": "string",
					"method": "string",
					"headers": "json"
				}
			},
			"dependencies": { "uploads": "MyUploads" },
			"errors": ["DirectUploadUnavailable"],
			"implementation": {
				"steps": [
					{
						"run": "newKey",
						"fn": { "import": "../new-key.ts#newKey" },
						"args": ["$input.contentType"],
						"params": { "fields": { "contentType": "string" } },
						"returns": "string",
						"as": "key"
					},
					{
						"service": "storage.uploadUrl",
						"args": [
							"$key",
							{ "contentType": "$input.contentType", "bytes": "$input.bytes" }
						],
						"as": "signed"
					},
					{
						"ensure": "exists",
						"value": "$signed",
						"error": "DirectUploadUnavailable"
					},
					{
						"build": "Upload",
						"values": {
							"ownerId": "$context.userId",
							"key": "$key",
							"contentType": "$input.contentType",
							"bytes": "$input.bytes",
							"status": "pending"
						},
						"as": "upload"
					},
					{ "create": "uploads", "value": "$upload", "as": "saved" },
					{
						"return": {
							"id": "$saved.id",
							"url": "$signed.url",
							"method": "$signed.method",
							"headers": "$signed.headers"
						}
					}
				]
			}
		},
		"ConfirmUpload": {
			"route": { "method": "post", "path": "/uploads/{id}/confirm" },
			"access": { "context": { "userId": "subject" } },
			"context": { "fields": { "userId": "string" } },
			"input": { "fields": { "id": "id" } },
			"response": { "fields": { "id": "id", "bytes": "integer" } },
			"dependencies": { "uploads": "MyUploads" },
			"errors": ["UploadNotFound", "UploadNotArrived"],
			"implementation": {
				"steps": [
					{ "find": "uploads.findById", "args": ["$input.id"], "as": "upload" },
					{ "ensure": "exists", "value": "$upload", "error": "UploadNotFound" },
					{
						"service": "storage.stat",
						"args": ["$upload.key"],
						"as": "found"
					},
					{
						"ensure": {
							"and": [
								{ "eq": ["$found.bytes", "$upload.bytes"] },
								{ "eq": ["$found.contentType", "$upload.contentType"] },
								{ "not": { "exists": "$found.contentEncoding" } }
							]
						},
						"error": "UploadNotArrived"
					},
					{
						"patch": "uploads",
						"id": "$input.id",
						"set": { "status": "ready" },
						"where": { "status": { "in": ["pending", "ready"] } },
						"as": "ready"
					},
					{ "ensure": "exists", "value": "$ready", "error": "UploadNotFound" },
					{ "return": { "id": "$ready.id", "bytes": "$ready.bytes" } }
				]
			}
		}
	},
	"commands": {
		"Uploads": {
			"useCases": { "request": "RequestUpload", "confirm": "ConfirmUpload" },
			"context": { "fields": { "userId": "string" } }
		}
	}
}
```

</details>

## In development

`memoryStorage` and `localStorage` sign no uploads, so `POST /uploads` answers 501 with them. Run MinIO on your machine, with `s3Storage({ endpoint: "http://localhost:9000", forcePathStyle: true, ... })`.

More: [File storage](../storage.md), [Jobs](../jobs.md), [Schedules](../schedules.md), [Services](../use-cases.md#services).
