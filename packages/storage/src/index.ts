/**
 * `@afora/storage`: the contract of a file storage, independent of any
 * backend. A use case puts, gets, deletes and links files through one
 * interface, `StorageService`, under the service `Storage`; keys are
 * checked by the contract before any backend sees them, and `keyOf` makes
 * one from an id and the checked media type. The in-memory storage and the
 * contract test kit are in `@afora/storage/testing`; the S3-compatible
 * backend in `@afora/storage/s3`; the local disk backend, experimental, in
 * `@afora/storage/std`.
 */
import { serviceOf } from "@afora/core";
import type { StorageService } from "./types";

export {
	InvalidStorageDeclaration,
	InvalidStorageKey,
	InvalidStorageRequest,
	StorageObjectNotFound,
	StorageTransportFailed,
} from "./exceptions";
export {
	isStorageKey,
	keyOf,
	MAX_KEY_BYTES,
	MAX_SEGMENT_LENGTH,
	MEDIA_EXTENSIONS,
	storageKeyIssue,
} from "./key";
export {
	DEFAULT_EXPIRES_IN,
	getOrThrow,
	isMediaType,
	MAX_EXPIRES_IN,
	MAX_UPLOAD_EXPIRES_IN,
	storageOf,
} from "./storage";
export type {
	ObjectStat,
	PutOptions,
	SignedUpload,
	StorageBackend,
	StorageService,
	StorageWithUploads,
	StoredObject,
	UploadUrlOptions,
	UrlOptions,
} from "./types";

/**
 * The file storage of an application, under the name `"storage"`: a use
 * case declares it in `dependencies`, and the application gives a storage
 * in `services.storage`.
 */
export const Storage = serviceOf<StorageService>("storage");
