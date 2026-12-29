/**
 * `@afora/storage/s3`: the storage on S3 and compatible services, with its
 * catalog builder. Stable, except `uploadUrl` and `stat` of the storage it
 * gives, which are experimental. See `docs/storage.md`.
 */
import { blueprintOf, environmentOf, type ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { s3Storage } from "./std/s3";
import type { StorageWithUploads } from "./types";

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
 * The catalog builder of `s3Storage`: the factory of the service, made by
 * `serviceFactoryOf` under the name `"s3Storage"`, so an `afora.json` names
 * it as `{ "use": "s3Storage", "options": { "bucket": "uploads", "region":
 * "us-east-1" } }`. The credentials are not options: they are read from
 * `S3Credentials` through the scope, when the service is made.
 *
 * The storage it gives has `uploadUrl` and `stat`, which stay experimental:
 * they are not part of the stable contract of this entry.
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
