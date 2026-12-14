/**
 * The kit against a real S3-compatible server (MinIO in the CI job
 * `integration-storage`). Skipped unless STORAGE_INTEGRATION=1. Reads
 * STORAGE_S3_ENDPOINT (http://localhost:9000), STORAGE_S3_BUCKET
 * (afora-kit), STORAGE_S3_REGION (us-east-1), AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY; the bucket is made when missing.
 */
import { beforeAll, describe, expect, it } from "bun:test";
import { s3Storage, s3StorageService } from "@afora/storage/std";
import { storageContract } from "@afora/storage/testing";
import { amzDateOf, authorizationOf, sha256Hex } from "../src/std/sigv4";

const enabled = process.env.STORAGE_INTEGRATION === "1";
const endpoint = process.env.STORAGE_S3_ENDPOINT ?? "http://localhost:9000";
const bucket = process.env.STORAGE_S3_BUCKET ?? "afora-kit";
const region = process.env.STORAGE_S3_REGION ?? "us-east-1";
const credentials = {
	accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? "",
	secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? "",
};
const run = enabled ? describe : describe.skip;

if (enabled) {
	beforeAll(async () => {
		// CreateBucket, signed by hand: the package has no bucket operations.
		const url = new URL(`${endpoint}/${bucket}`);
		const date = new Date();
		const payloadHash = await sha256Hex("");
		const headers = {
			"x-amz-content-sha256": payloadHash,
			"x-amz-date": amzDateOf(date).amzDate,
		};
		const authorization = await authorizationOf({
			method: "PUT",
			url,
			headers,
			payloadHash,
			region,
			service: "s3",
			credentials,
			date,
		});
		const response = await fetch(url, {
			method: "PUT",
			headers: { ...headers, authorization },
		});
		const text = await response.text();
		if (!response.ok && !text.includes("BucketAlreadyOwnedByYou")) {
			throw new Error(`CreateBucket failed: ${response.status} ${text}`);
		}
	});
}

storageContract(
	{ describe: run, it, expect },
	{
		name: "s3Storage against a real S3-compatible server",
		fetchUrls: true,
		create: () =>
			s3Storage({
				bucket,
				region,
				endpoint,
				forcePathStyle: true,
				// CI reaches MinIO by its address on an internal Docker network, not loopback.
				insecure: true,
				credentials,
			}),
	},
);

storageContract(
	{ describe: run, it, expect },
	{
		name: "s3StorageService, the catalog entry, credentials from S3Credentials",
		use: "s3Storage",
		fetchUrls: true,
		// As an application does: the variables of the environment, from the process.
		scope: { environment: (environment) => environment.load() as never },
		create: s3StorageService({
			bucket,
			region,
			endpoint,
			forcePathStyle: true,
			insecure: true,
		}),
	},
);
