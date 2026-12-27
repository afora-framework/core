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
