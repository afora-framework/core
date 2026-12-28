# Images

`@afora/storage/images` keeps the image of an entity in a [storage](storage.md) and makes its variants after the upload: a thumbnail, a size for a page, each in the formats you choose. The row holds keys and sizes, never bytes. The upload is checked before anything is stored, the original is rewritten without its metadata (the place a photo was taken among it), and the objects of an image that was replaced or removed are removed too.

It is experimental: it may change in any release (see [API tiers](api-tiers.md)).

```bash
bun add @afora/core @afora/storage sharp
# or: npm install @afora/core @afora/storage sharp
```

[`sharp`](https://sharp.pixelplumbing.com) is an optional peer, `>=0.33.0 <1`: only an application that uses `sharpImageProcessor` installs it. Where it is missing, `setImage` says so and stores nothing.

## Declaring an image

`ctx.image`, from the blueprint plugin `imagePlugin` (or `imageOf`, the same without a plugin), declares the field. The formula `illustrated` gives the entity the use cases that write it. The key must be optional, since a row is made before its image is sent, and in `change`.

```ts
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	Std,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { memoryStorage } from "@afora/storage/testing";
import { ImageFormulas, imagePlugin, imageUrls } from "@afora/storage/images";
import { sharpImageProcessor } from "@afora/storage/images/sharp";

const blueprintOf = blueprintBuilderOf(Std, imagePlugin);

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		cover: ctx.optionalOf(
			ctx.image.with({
				variants: {
					thumb: { width: 200, height: 200, fit: "cover" },
					page: { width: 1200 },
				},
				formats: ["webp"],
			}),
		),
	})),
	{
		name: "Post",
		change: ["title", "cover"],
		formulas: [ImageFormulas.context.illustrated({ image: "cover" })],
	},
) {}

const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "create", "patch", "delete"],
});

const storage = memoryStorage(); // s3Storage in production
const processor = sharpImageProcessor();

/** Answers the addresses of the image, not its keys. */
class ReadPost extends useCaseOf({
	name: "ReadPost",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf((ctx) => ({
		title: ctx.text,
		cover: ctx.optionalOf(ctx.json),
	})),
	dependencies: { posts: Posts },
	access: { public: true },
	route: { method: "get", path: "/posts/{id}" },
}) {
	override async execute({ posts = this.dependencies.posts } = {}) {
		const post = await posts.findById(this.input.id);
		const cover = await imageUrls(post?.toJSON().cover, {
			field: Post.blueprint.properties.cover,
			storage,
		});
		// { original: { url, width, height }, variants: { thumb: { webp } } }
		return { title: post?.title ?? "", cover: cover as never };
	}
}

const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, {
		path: "/posts",
		actions: ["create", "delete"],
		access: {
			create: { public: true },
			delete: { public: true },
			setImage: { public: true },
			removeImage: { public: true },
		},
	}),
	transaction: true, // subscriptions need it
});
const Reading = commandOf({
	name: "Reading",
	useCases: { read: ReadPost },
	transaction: true,
});

const Deliveries = deliveriesOf();

const app = applicationOf({
	name: "blog",
	entities: { Post, Delivery },
	repositories: { Posts, Deliveries },
	commands: { Blog, Reading },
	provider: inMemoryProvider(),
	delivery: { repository: Deliveries },
	services: {
		storage: () => storage,
		imageProcessor: () => processor,
	},
});
```

The services are named `storage` and `imageProcessor`. The job runs when the [deliveries](deliveries.md) do: `app.start()`, or `app.deliveries.drain()` from a cron or a test.

`public` is for the example. Say who may call `setImage` and `removeImage` as for any operation. Over an entity that is `ownable` both check the owner by `userId` of the context, so give them the access that fills it: `{ context: { userId: "subject" } }`. A repository with soft deletion also needs the action `findMany`.

### The options

| Option      | What it takes                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `variants`  | 1 to 10, by name. Each has a `width`, a `height` if it fits a box, and `fit`, `"inside"` by default |
| `formats`   | 1 to 3 of `"webp"`, `"avif"`, `"jpeg"` and `"png"`: every variant is made in each                 |
| `maxBytes`  | The most bytes of an upload, 10 MB by default                                                     |
| `maxPixels` | The most pixels of an upload, 24,000,000 by default                                               |

A side is 1 to 4096 pixels. No variant is larger than the upload. A variant or a format added to a field later is not made for images already `ready`: `imageUrls` gives the address of the original there, with the size of the variant. Send the image again to make it. `inside` keeps the proportions and fits the box; `cover` fills it and cuts what is left over; `contain` fits and pads, with nothing where the format has transparency and with white in JPEG.

## The operations

| Operation                | What it does                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `POST /posts/{id}/image` | `setImage`: a multipart body with the part `file`; it answers `{ item }`, the image pending |
| `DELETE /posts/{id}/image` | `removeImage`: the key has no value from then on                                         |

`create` and `update` refuse the key, so only these write it. So do `revise` and `addPage` of [content](content.md#revisions): no revision holds the image, and **replacing it changes a published page at once.** JPEG, PNG, WebP and AVIF are taken. A file of another type, or with more bytes or pixels than declared, is a 400 with an issue at `file` (`InvalidImage`) and nothing is stored or decoded: the type and the size are read from the bytes of the file, not from what the client says. A file declared as an image whose first bytes are not of it is refused before, by the output, with a 400 too (`InvalidFileContent`). `maxBytes` is looked at once the body is read: limit the size of a request in the server or the proxy (see [uploads](outputs.md)).

## The job and the states

The value of the field has a `state`:

1. `"pending"`: the upload is stored under `uploads/`, and the job is recorded in the same write.
2. `"ready"`: the job wrote the original without its metadata and every variant under `images/`, moved the field to them in one conditional write, and removed the upload.
3. `"failed"`: the job failed 10 times. The upload stays until the image is replaced or removed. The application [logs](logging.md) `images.failed`, with the entity, the id and the error, never the file.

The original that is kept is not the file that was sent: it is **encoded again**, and the file sent is removed. `sharpImageProcessor` writes it with little loss (JPEG and WebP at quality 92, AVIF at 80, PNG lossless), in sRGB and 8 bits, so a 16-bit PNG loses depth. Keep the file elsewhere if you need it as it was.

An image replaced or removed while its job runs leaves nothing of that job. A job run twice does the work once. A process that stops half way is done again when the lease of the delivery ends.

The job runs inside its command, as every subscription does, so it holds a connection of the database while the images are processed. Measured with `sharpImageProcessor` and its default of one thread, for a JPEG of 12 megapixels (3.3 MB), the original and three variants (200 cover, 800, 1600) in two formats took 1.3 to 1.5 s as WebP and JPEG, and 10.6 to 11.8 s as WebP and AVIF, on an 8-core machine that was busy with other work. So declare few formats, AVIF only if you need it, give the pool of the database room for the jobs that run at once, and keep the worst case under the [lease of a delivery](deliveries.md), 5 minutes.

## Serving it

<!-- docs:code continue -->

```ts
import { outputOf } from "@afora/core";
import { hono } from "@afora/hono";

const Api = outputOf({ name: "Api", commands: app, pipe: [hono()] });
export default Api.build();
app.start(); // runs the jobs
```

## The addresses

`imageUrls` gives the addresses of an image and of its variants, to answer with, as `ReadPost` above does. The value of the field holds keys, the one of the upload among them while pending, and every operation that answers the entity answers them (`setImage`, `removeImage`, and `get` or `list` of a resource): where readers should not see keys, answer a response of your own.

A signed address lasts what the storage says, 15 minutes by default, or `expiresIn` seconds. With `publicUrl`, the address of a public bucket or of a server of your own, what is under `images/` is addressed as `<publicUrl>/<key>`, unsigned; an upload never is. `localStorage` gives no address of its own, so it gives sizes alone unless there is a `publicUrl`.

An address is given only for what this package wrote: the key of the value, and variants under `images/`, in the same directory as it. Any other key gets the size alone, or nothing.

While the image is not ready there are no addresses, only the sizes the variants will have: the upload still holds its metadata. `serveOriginal: true` gives the address of the upload in each place meanwhile (and after a failure). **That shows whoever reads the answer the metadata of the file, the place a photo was taken included.** A storage that gives no address, such as `memoryStorage`, gives sizes alone.

Keep the storage private and give signed addresses, or make `images/` public, give its `publicUrl`, and nothing else. **Never make `uploads/` public:** it holds files as they were sent.

## Removal

The objects of an image are removed, by a job, when it is replaced, removed with `removeImage`, or its row is deleted through a command (a cascade included). A removal that fails is tried again. A soft-deleted row keeps its objects, as it may be restored. The job of a row soft-deleted before it ran takes no write: it fails and is tried again, for about 85 minutes. A row restored in that time gets its variants; after it the delivery is dead and the image stays `pending`, the upload kept, until `app.deliveries.retry(id)` or a new image. **A row that expires, or that is purged in the database, leaves its objects in the storage:** nothing tells the application of it. Remove them with a lifecycle rule of the storage, or delete the rows through a command before.

The keys are `uploads/<Entity>/<id>/<random>` and `images/<Entity>/<id>/<random>/<file>`. An id that cannot be a segment of a key appears as `_` and its SHA-256.

## Memory

An image is decoded whole. `sharpImageProcessor` works on one image at a time in a process, whatever asks, so deliveries that run at once wait for each other. Peak resident memory of a process doing the job of one upload of 24 million pixels (the clean original and three widths, 200, 800 and 1600, in WebP and JPEG), on macOS with `sharp` 0.35:

| Upload                 | One job | Five at once |
| ---------------------- | ------- | ------------ |
| Lossless WebP (1 KB)   | 990 MB  | 1,000 MB     |
| Progressive JPEG       | 890 MB  | 1,110 MB     |
| PNG of 16 bits         | 360 MB  | 360 MB       |
| PNG of 8 bits          | 150 MB  | 170 MB       |

The bytes of a file say little about it: the first is 1 KB. Give the process that runs the jobs 1.5 GB, or lower `maxPixels`: at 12,000,000, five at once peaked under 600 MB. Run the jobs apart from the requests if they must not share a limit.

## A processor of your own

`ImageProcessor` is `process(bytes, { width, height, fit, format, maxPixels, original })`, where `original` asks for little loss, and an optional `ready()` that rejects when it cannot run, which `setImage` asks before it stores anything. `imageProcessorContract` of `@afora/storage/testing` checks it: sizes, orientation, that no metadata is written, what is refused. `memoryImageProcessor` decodes nothing and writes a black PNG of the right size, for tests.

`sharpImageProcessor({ concurrency })` applies the orientation of the source, converts to sRGB, writes no EXIF, XMP, IPTC or colour profile, reads the first frame of an animation and refuses a file that is cut or holds more than `maxPixels`. `concurrency`, 1 by default, is the number of threads of `sharp`, a setting of the whole process.

A value of the field is data: keys and sizes. A field of `imageOf` that `illustrated` does not guard takes it from the input of `create` and `update`, so a client could name any object of the storage. Declare the formula, or never take the value from a client.

The formula and the field are declared in TypeScript: an [`afora.json`](afora-json.md) refuses them, and an application that has them is not extracted to one.
