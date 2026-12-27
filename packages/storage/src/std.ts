/**
 * `@afora/storage/std`: ready backends, experimental. `localStorage` is
 * promoted to stable when the kit passes on Linux, macOS and Windows paths
 * in CI; `s3Storage` when the kit passes against a real S3-compatible server
 * (MinIO) in a CI job that is required. See `docs/storage.md`.
 */
import { blueprintOf, environmentOf, type ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { localStorage } from "./std/local";
import { s3Storage } from "./std/s3";
import type { StorageWithUploads } from "./types";

export { type LocalStorageOptions, localStorage } from "./std/local";
export { type Fetch, type S3StorageOptions, s3Storage } from "./std/s3";
export type { AwsCredentials } from "./std/sigv4";

/**
 * The credentials of `s3StorageService`, read from the process variables
 * every S3 client reads: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and,
 * for temporary credentials, `AWS_SESSION_TOKEN`. Loaded on first use.
 */
export const S3Credentials = environmentOf(
	blueprintOf((ctx) => ({
		AWS_ACCESS_KEY_ID: ctx.string,
		AWS_SECRET_ACCESS_KEY: ctx.string,
		AWS_SESSION_TOKEN: ctx.optional.string,
	})),
);

/** The JSON options of {@link localStorageService}. */
export interface LocalStorageServiceOptions {
	readonly directory: string;
}

/** The JSON options of {@link s3StorageService}: where the bucket is, never the credentials. */
export interface S3StorageServiceOptions {
	readonly bucket: string;
	readonly region: string;
	readonly endpoint?: string;
	readonly forcePathStyle?: boolean;
	/** Dangerous: an http endpoint off loopback, in the clear (see `s3Storage`). */
	readonly insecure?: boolean;
}

/**
 * The catalog builder of `localStorage`: the factory of the service, made
 * by `serviceFactoryOf` under the name `"localStorage"`, so an `afora.json`
 * names it as `{ "use": "localStorage", "options": { "directory": "uploads" } }`.
 */
export function localStorageService(
	options: LocalStorageServiceOptions,
): ServiceFactory<StorageWithUploads> {
	return serviceFactoryOf({
		name: "localStorage",
		options,
		create: (_scope, { directory }) => localStorage({ directory }),
	});
}

/**
 * The catalog builder of `s3Storage`: the factory of the service, made by
 * `serviceFactoryOf` under the name `"s3Storage"`, so an `afora.json` names
 * it as `{ "use": "s3Storage", "options": { "bucket": "uploads", "region":
 * "us-east-1" } }`. The credentials are not options: they are read from
 * `S3Credentials` through the scope, when the service is made.
 */
export function s3StorageService(
	options: S3StorageServiceOptions,
): ServiceFactory<StorageWithUploads> {
	return serviceFactoryOf({
		name: "s3Storage",
		options,
		create: (scope, { bucket, region, endpoint, forcePathStyle, insecure }) => {
			const env = scope.environment(S3Credentials);
			return s3Storage({
				bucket,
				region,
				...(endpoint === undefined ? {} : { endpoint }),
				...(forcePathStyle === undefined ? {} : { forcePathStyle }),
				...(insecure === undefined ? {} : { insecure }),
				credentials: {
					accessKeyId: env.AWS_ACCESS_KEY_ID,
					secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
					...(env.AWS_SESSION_TOKEN === undefined
						? {}
						: { sessionToken: env.AWS_SESSION_TOKEN }),
				},
			});
		},
	});
}

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/storage/std`).
 */
export const services = [
	{
		name: "localStorage",
		module: "@afora/storage/std",
		export: "localStorageService",
		methods: {
			put: [2, 3],
			get: 1,
			delete: 1,
			exists: 1,
			url: [1, 2],
			uploadUrl: 2,
			stat: 1,
		},
		description:
			"A file storage on a local directory (experimental): every key resolves inside it, a symbolic link that leaves it is refused, and writes go through a temporary file and a rename.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["directory"],
			properties: { directory: { type: "string", minLength: 1 } },
		},
	},
	{
		name: "s3Storage",
		module: "@afora/storage/std",
		export: "s3StorageService",
		methods: {
			put: [2, 3],
			get: 1,
			delete: 1,
			exists: 1,
			url: [1, 2],
			uploadUrl: 2,
			stat: 1,
		},
		description:
			"A file storage on S3 or a compatible service such as R2 or MinIO (experimental), signed with SigV4 over fetch. The credentials are read from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["bucket", "region"],
			properties: {
				bucket: { type: "string" },
				region: { type: "string" },
				endpoint: { type: "string" },
				forcePathStyle: { type: "boolean" },
				insecure: { type: "boolean" },
			},
		},
	},
] as const;
