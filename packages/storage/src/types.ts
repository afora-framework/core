/** What `put` gives: the key, the size and the content type stored. */
export interface StoredObject {
	readonly key: string;
	/** The size of what was stored, in bytes. */
	readonly bytes: number;
	/** The media type stored with the object. */
	readonly contentType: string;
}

/** The options of `put`. */
export interface PutOptions {
	/**
	 * The media type stored with the object: the one the input checked. The
	 * `type` of the blob by default, else `application/octet-stream`.
	 */
	readonly contentType?: string;
}

/** The options of `url`. */
export interface UrlOptions {
	/** For how many seconds a signed URL is valid: 1 to 604800 (7 days), 900 by default. */
	readonly expiresIn?: number;
}

/** What `uploadUrl` takes: the one object the client may send. Experimental. */
export interface UploadUrlOptions {
	/** The media type the client must send, stored with the object. */
	readonly contentType: string;
	/** The exact size of the body, in bytes. */
	readonly bytes: number;
	/** For how many seconds the URL is valid: 1 to 3600, 900 by default. */
	readonly expiresIn?: number;
}

/**
 * What a client needs to send one object straight to the storage. The URL
 * is a secret until it expires: whoever has it can send the object.
 * Experimental.
 */
export interface SignedUpload {
	readonly url: string;
	readonly method: "PUT";
	/**
	 * The headers to send as they are. `Content-Length` is not among them: the
	 * client sets it from the body, and a browser lets no script write it.
	 */
	readonly headers: Readonly<Record<string, string>>;
}

/** What `stat` gives. Experimental. */
export interface ObjectStat extends StoredObject {
	/**
	 * The `Content-Encoding` stored with the object, when there is one. A
	 * client can add it to an upload, and `get` would then decompress the body.
	 */
	readonly contentEncoding?: string;
}

/**
 * A file storage: the value of the service `Storage`. Every key is checked
 * before the backend runs (`InvalidStorageKey`), whatever the backend.
 */
export interface StorageService {
	/** The name of the backend (`"memory"`, `"local"`, `"s3"`, or a backend's own). */
	readonly backend: string;
	/** Stores `body` under `key`, replacing what was there. */
	put(key: string, body: Blob, options?: PutOptions): Promise<StoredObject>;
	/** The object under `key`, with its content type as `type`, or `undefined`. */
	get(key: string): Promise<Blob | undefined>;
	/** Removes the object under `key`; nothing happens when there is none. */
	delete(key: string): Promise<void>;
	/** Whether there is an object under `key`. */
	exists(key: string): Promise<boolean>;
	/**
	 * A URL that reads the object: a signed one valid for `expiresIn`
	 * seconds, or a public one, or `undefined` when the backend has none.
	 * Serve it from another origin than the application's.
	 */
	url(key: string, options?: UrlOptions): Promise<string | undefined>;
	/**
	 * What a client needs to send one object of this size and type straight to
	 * the storage, or `undefined` when the backend has no signed uploads. The
	 * storage refuses any other size or type, and never replaces an object
	 * that is already under the key. Absent from a storage written before it,
	 * without `storageOf`. Experimental.
	 */
	uploadUrl?(
		key: string,
		options: UploadUrlOptions,
	): Promise<SignedUpload | undefined>;
	/**
	 * The size and content type of the object under `key`, or `undefined` when
	 * there is none. A backend without `stat` reads the object to tell.
	 * Absent as `uploadUrl` may be. Experimental.
	 */
	stat?(key: string): Promise<ObjectStat | undefined>;
}

/**
 * A storage that has `uploadUrl` and `stat`: what `storageOf` and the
 * backends of the package give. `uploadUrl` still gives `undefined` when the
 * backend signs no upload. Experimental.
 */
export interface StorageWithUploads extends StorageService {
	/** As in `StorageService`, always there. Experimental. */
	uploadUrl(
		key: string,
		options: UploadUrlOptions,
	): Promise<SignedUpload | undefined>;
	/** As in `StorageService`, always there. Experimental. */
	stat(key: string): Promise<ObjectStat | undefined>;
}

/**
 * What a backend implements, given to `storageOf`. Every key it gets was
 * already checked, every body is a `Blob` and every content type a media
 * type; an error it throws that is not an afora `Exception` becomes
 * `StorageTransportFailed`.
 */
export interface StorageBackend {
	/** The name of the backend, an identifier. */
	readonly name: string;
	put(key: string, body: Blob, contentType: string): Promise<void>;
	get(key: string): Promise<Blob | undefined>;
	delete(key: string): Promise<void>;
	exists(key: string): Promise<boolean>;
	/** A URL that reads the object for `expiresIn` seconds; without it, `url` gives `undefined`. */
	url?(key: string, expiresIn: number): Promise<string | undefined>;
	/**
	 * Signs the upload of one object; without it, `uploadUrl` gives
	 * `undefined`. The storage itself must refuse a body of another size or
	 * type, and an upload to a key that already holds an object. Experimental.
	 */
	uploadUrl?(
		key: string,
		upload: Required<UploadUrlOptions>,
	): Promise<SignedUpload | undefined>;
	/** The size and type of an object without reading it; without it, `get` is used. Experimental. */
	stat?(key: string): Promise<Omit<ObjectStat, "key"> | undefined>;
}
