/**
 * The kit against a real S3-compatible server (MinIO in the CI job
 * `storage-s3`). Skipped unless STORAGE_INTEGRATION=1. Reads
 * STORAGE_S3_ENDPOINT (http://localhost:9000), STORAGE_S3_BUCKET
 * (afora-kit), STORAGE_S3_REGION (us-east-1), AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY; the bucket is made when missing.
 */
import { beforeAll, describe, expect, it, test } from "bun:test";
import type { SignedUpload } from "@afora/storage";
import { s3Storage, s3StorageService } from "@afora/storage/std";
import { storageContract } from "@afora/storage/testing";
import { recorded } from "../../../tests/support/record";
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

// GitHub sets GITHUB_JOB, so a misspelled variable cannot make the required
// job pass with the kit skipped.
test("the required job really reaches a server (#485)", () => {
	if (process.env.GITHUB_JOB === "storage-s3") expect(enabled).toBe(true);
});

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

storageContract(recorded("storage-s3", { describe: run, it, expect }), {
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
});

storageContract(recorded("storage-s3", { describe: run, it, expect }), {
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
});

run("uploadUrl of s3Storage against a real S3-compatible server", () => {
	const storage = s3Storage({
		bucket,
		region,
		endpoint,
		forcePathStyle: true,
		insecure: true,
		credentials,
	});
	const keyFor = (name: string) => `upload/${crypto.randomUUID()}/${name}`;
	const sign = async (key: string, options = {}) =>
		(await storage.uploadUrl(key, {
			contentType: "image/png",
			bytes: 5,
			...options,
		})) as SignedUpload;
	const send = async (
		{ url, method, headers }: SignedUpload,
		body: string,
		extra: Record<string, string> = {},
	) => {
		const response = await fetch(url, {
			method,
			headers: { ...headers, ...extra },
			body: new TextEncoder().encode(body),
		});
		await response.arrayBuffer();
		return response.status;
	};

	test("an expired URL is refused (#487)", async () => {
		const key = keyFor("late.png");
		const upload = await sign(key, { expiresIn: 1 });
		// By the clock of the server, which can be behind the one that signed.
		const query = new URL(upload.url).searchParams.get("X-Amz-Date") ?? "";
		const signedAt = Date.parse(
			query.replace(/^(....)(..)(..T..)(..)(..Z)$/, "$1-$2-$3:$4:$5"),
		);
		const now = async () =>
			Date.parse((await fetch(endpoint)).headers.get("date") ?? "");
		while ((await now()) <= signedAt + 2_000) await Bun.sleep(200);
		expect(await send(upload, "12345")).toBe(403);
		expect(await storage.exists(key)).toBe(false);
	}, 20_000);

	test("of uploads at once to one key, one is stored and never replaced (#487)", async () => {
		const key = keyFor("race.png");
		const upload = await sign(key);
		const bodies = ["11111", "22222", "33333", "44444", "55555"];
		const statuses = await Promise.all(
			bodies.map((body) => send(upload, body)),
		);
		expect(statuses.filter((status) => status === 200)).toHaveLength(1);
		const stored = bodies[statuses.indexOf(200)] as string;
		expect(await send(upload, "later")).toBe(412);
		expect(await (await storage.get(key))?.text()).toBe(stored);
		await storage.delete(key);
	});

	test("an upload cannot become a copy of another object (#487)", async () => {
		const other = keyFor("other.png");
		await storage.put(other, new Blob(["other"], { type: "image/png" }));
		const key = keyFor("copy.png");
		const upload = await sign(key);
		const source = { "x-amz-copy-source": `/${bucket}/${other}` };
		expect(await send(upload, "12345", source)).toBe(412);
		const { "x-amz-copy-source-if-match": _, ...headers } = upload.headers;
		expect(await send({ ...upload, headers }, "12345", source)).not.toBe(200);
		expect(await storage.exists(key)).toBe(false);
		await storage.delete(other);
	});

	test("a Content-Encoding the client adds is told by stat (#487)", async () => {
		const key = keyFor("encoded.png");
		expect(
			await send(await sign(key), "12345", { "content-encoding": "gzip" }),
		).toBe(200);
		expect((await storage.stat(key))?.contentEncoding).toBe("gzip");
		await storage.delete(key);
	});

	test("the preflight a browser sends is answered, and so is the PUT from its origin (#487)", async () => {
		const key = keyFor("browser.png");
		const upload = await sign(key);
		const origin = "https://app.example.com";
		const preflight = await fetch(upload.url, {
			method: "OPTIONS",
			headers: {
				origin,
				"access-control-request-method": upload.method,
				"access-control-request-headers": Object.keys(upload.headers)
					.sort()
					.join(","),
			},
		});
		expect(preflight.ok).toBe(true);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"PUT",
		);
		const allowed = preflight.headers
			.get("access-control-allow-headers")
			?.toLowerCase();
		for (const name of Object.keys(upload.headers)) {
			expect(allowed).toContain(name);
		}
		expect(await send(upload, "12345", { origin })).toBe(200);
		await storage.delete(key);
	});
});
