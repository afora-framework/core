/**
 * `@afora/storage/std`: ready backends. `localStorage` is experimental, and is
 * promoted to stable when the kit passes on Linux, macOS and Windows paths in
 * CI. `s3Storage` and its builder are stable, the same objects as in
 * `@afora/storage/s3`, except `uploadUrl` and `stat` of the storage, which are
 * experimental. See `docs/storage.md`.
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { localStorage } from "./std/local";
import type { StorageWithUploads } from "./types";

export {
	type AwsCredentials,
	type Fetch,
	S3Credentials,
	type S3StorageOptions,
	type S3StorageServiceOptions,
	s3Storage,
	s3StorageService,
} from "./s3";
export { type LocalStorageOptions, localStorage } from "./std/local";

/** The JSON options of {@link localStorageService}. */
export interface LocalStorageServiceOptions {
	readonly directory: string;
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
			"A file storage on S3 or a compatible service such as R2 or MinIO, signed with SigV4 over fetch. The credentials are read from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN.",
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
