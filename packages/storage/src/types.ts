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
}
