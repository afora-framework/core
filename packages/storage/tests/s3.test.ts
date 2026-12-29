import { afterEach, describe, expect, it, setSystemTime, test } from "bun:test";
import {
	InvalidStorageDeclaration,
	type StorageService,
	StorageTransportFailed,
} from "@afora/storage";
import { s3Storage } from "@afora/storage/std";
import { storageContract } from "@afora/storage/testing";
import exchanges from "./fixtures/s3/exchanges.json";
import { fakeS3, TEST_CREDENTIALS } from "./fixtures/s3-server";

// The kit against a fake S3 that checks every signature the way S3 does.
storageContract(
	{ describe, it, expect },
	{
		name: "s3Storage, path style, against a fake S3",
		create: () =>
			s3Storage({
				bucket: "uploads",
				region: "us-east-1",
				endpoint: "http://localhost:9000",
				forcePathStyle: true,
				credentials: TEST_CREDENTIALS,
				fetch: fakeS3().fetch,
			}),
	},
);
storageContract(
	{ describe, it, expect },
	{
		name: "s3Storage, virtual-hosted, against a fake S3",
		create: () =>
			s3Storage({
				bucket: "uploads",
				region: "auto",
				endpoint: "https://account.r2.cloudflarestorage.com",
				credentials: async () => TEST_CREDENTIALS,
				fetch: fakeS3({ region: "auto" }).fetch,
			}),
	},
);

type Exchange = (typeof exchanges)[number];

/**
 * Replays the exchanges of `fixtures/s3/exchanges.json`: the request
 * s3Storage sends must be the one recorded, byte for byte (signature
 * included), and the answer is the one of the S3 API reference for it.
 */
function replaying(exchange: Exchange): StorageService {
	return s3Storage({
		bucket: "examplebucket",
		region: "us-east-1",
		endpoint: "https://s3.amazonaws.com",
		credentials: TEST_CREDENTIALS,
		fetch: async (url, init) => {
			const headers = Object.fromEntries(
				Object.entries(init?.headers as Record<string, string>).sort(),
			);
			const body =
				init?.body === undefined
					? undefined
					: new TextDecoder().decode(init.body as Uint8Array);
			expect({
				method: init?.method,
				url,
				headers,
				...(body === undefined ? {} : { body }),
			}).toEqual(exchange.request as never);
			const { status, headers: answer, body: text } = exchange.response;
			return new Response(text === "" ? null : text, {
				status,
				headers: answer,
			});
		},
	});
}

const named = (name: string): Exchange => {
	const found = exchanges.find((exchange) => exchange.name === name);
	if (found === undefined) throw new Error(`No exchange "${name}".`);
	return found;
};

describe("s3Storage against recorded exchanges", () => {
	afterEach(() => setSystemTime());
	const at = () => setSystemTime(new Date("2013-05-24T00:00:00Z"));

	test("PutObject sends the body signed with its SHA-256 and the content type (#331)", async () => {
		at();
		const stored = await replaying(named("PutObject")).put(
			"avatars/u1.txt",
			new Blob(["Welcome to Amazon S3."]),
			{ contentType: "text/plain" },
		);
		expect(stored).toEqual({
			key: "avatars/u1.txt",
			bytes: 21,
			contentType: "text/plain",
		});
	});

	test("GetObject gives the body with its content type (#331)", async () => {
		at();
		const found = await replaying(named("GetObject")).get("avatars/u1.txt");
		expect(await found?.text()).toBe("Welcome to Amazon S3.");
		expect(found?.type.split(";")[0]).toBe("text/plain");
	});

	test("NoSuchKey is undefined, NoSuchBucket a failure (#331)", async () => {
		at();
		expect(
			await replaying(named("GetObject of a missing key (NoSuchKey)")).get(
				"avatars/missing.txt",
			),
		).toBeUndefined();
		const error = await replaying(
			named("GetObject in a missing bucket (NoSuchBucket)"),
		)
			.get("avatars/u1.txt")
			.catch((e) => e);
		expect(error).toBeInstanceOf(StorageTransportFailed);
		expect(error.details).toEqual({
			backend: "s3",
			status: 404,
			detail: "NoSuchBucket",
		});
	});

	test("HeadObject answers exists, DeleteObject deletes (#331)", async () => {
		at();
		expect(await replaying(named("HeadObject")).exists("avatars/u1.txt")).toBe(
			true,
		);
		expect(
			await replaying(named("HeadObject of a missing key")).exists(
				"avatars/missing.txt",
			),
		).toBe(false);
		await replaying(named("DeleteObject")).delete("avatars/u1.txt");
	});

	test("an error of S3 throws StorageTransportFailed with the status and the code, not the message (#331)", async () => {
		at();
		const cases = [
			["PutObject denied (AccessDenied)", 403, "AccessDenied"],
			[
				"GetObject with a wrong secret (SignatureDoesNotMatch)",
				403,
				"SignatureDoesNotMatch",
			],
			["GetObject when S3 is down (ServiceUnavailable)", 503, "SlowDown"],
		] as const;
		for (const [name, status, detail] of cases) {
			const storage = replaying(named(name));
			const error = await (name.startsWith("Put")
				? storage.put("avatars/u2.txt", new Blob(["x"]), {
						contentType: "text/plain",
					})
				: storage.get("avatars/u1.txt")
			).catch((e) => e);
			expect(error).toBeInstanceOf(StorageTransportFailed);
			expect(error.details).toEqual({ backend: "s3", status, detail });
			expect(JSON.stringify(error.details)).not.toContain("Message");
		}
	});

	test("url is the presigned URL of the AWS example (#331)", async () => {
		at();
		const storage = s3Storage({
			bucket: "examplebucket",
			region: "us-east-1",
			endpoint: "https://s3.amazonaws.com",
			credentials: TEST_CREDENTIALS,
			fetch: async () => {
				throw new Error("url makes no request");
			},
		});
		expect(await storage.url("test.txt", { expiresIn: 86400 })).toBe(
			"https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
		);
	});
});

describe("s3Storage", () => {
	test("an http endpoint is accepted on loopback, refused elsewhere, and accepted there with insecure: true (#331)", () => {
		const of = (endpoint: string, insecure?: boolean) => () =>
			s3Storage({
				bucket: "uploads",
				region: "us-east-1",
				endpoint,
				credentials: TEST_CREDENTIALS,
				...(insecure === undefined ? {} : { insecure }),
			});
		for (const endpoint of [
			"http://localhost:9000",
			"http://127.0.0.1:9000",
			"http://127.10.0.3",
			"http://[::1]:9000",
			"https://minio.internal",
		]) {
			expect(of(endpoint)).not.toThrow();
		}
		for (const endpoint of [
			"http://minio.internal:9000",
			"http://172.18.0.2:9000",
			"http://localhost.evil.example",
			"http://128.0.0.1",
		]) {
			expect(of(endpoint)).toThrow(InvalidStorageDeclaration);
			expect(of(endpoint, false)).toThrow(InvalidStorageDeclaration);
			expect(of(endpoint, true)).not.toThrow();
		}
		expect(of("http://localhost:9000", "yes" as unknown as boolean)).toThrow(
			InvalidStorageDeclaration,
		);
	});

	test("a bucket with a dot goes in the path over https, where the host would not match the certificate (#331)", async () => {
		const urls: string[] = [];
		const record = async (url: string) => {
			urls.push(url);
			return new Response(null, { status: 200 });
		};
		const of = (bucket: string, endpoint: string) =>
			s3Storage({
				bucket,
				region: "us-east-1",
				endpoint,
				credentials: TEST_CREDENTIALS,
				fetch: record,
			});
		await of("my.bucket", "https://s3.us-east-1.amazonaws.com").exists(
			"a/b.txt",
		);
		await of("my-bucket", "https://s3.us-east-1.amazonaws.com").exists(
			"a/b.txt",
		);
		await of("my.bucket", "http://localhost:9000").exists("a/b.txt");
		expect(urls).toEqual([
			"https://s3.us-east-1.amazonaws.com/my.bucket/a/b.txt",
			"https://my-bucket.s3.us-east-1.amazonaws.com/a/b.txt",
			"http://my.bucket.localhost:9000/a/b.txt",
		]);
	});

	test("a presigned URL is read by the fake S3 until it expires (#331)", async () => {
		const s3 = fakeS3();
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			endpoint: "http://localhost:9000",
			forcePathStyle: true,
			credentials: TEST_CREDENTIALS,
			fetch: s3.fetch,
		});
		await storage.put("a.txt", new Blob(["signed"]), {
			contentType: "text/plain",
		});
		const url = (await storage.url("a.txt", { expiresIn: 60 })) as string;
		expect(await (await s3.fetch(url)).text()).toBe("signed");
		setSystemTime(new Date(Date.now() + 61_000));
		try {
			expect((await s3.fetch(url)).status).toBe(403);
		} finally {
			setSystemTime();
		}
	});

	test("temporary credentials send x-amz-security-token, signed (#331)", async () => {
		const credentials = {
			...TEST_CREDENTIALS,
			sessionToken: "session/token+1",
		};
		const s3 = fakeS3({ credentials });
		let headers: Record<string, string> = {};
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			endpoint: "http://localhost:9000",
			forcePathStyle: true,
			credentials,
			fetch: (url, init) => {
				headers = init?.headers as Record<string, string>;
				return s3.fetch(url, init);
			},
		});
		await storage.put("t.txt", new Blob(["x"]));
		expect(headers["x-amz-security-token"]).toBe("session/token+1");
		expect(headers.authorization).toContain("x-amz-security-token");
		expect(await storage.url("t.txt")).toContain(
			"X-Amz-Security-Token=session%2Ftoken%2B1",
		);
	});

	test("a wrong secret is refused by the server and gives StorageTransportFailed (#331)", async () => {
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			endpoint: "http://localhost:9000",
			forcePathStyle: true,
			credentials: { ...TEST_CREDENTIALS, secretAccessKey: "wrong" },
			fetch: fakeS3().fetch,
		});
		const error = await storage.get("a.txt").catch((e) => e);
		expect(error).toBeInstanceOf(StorageTransportFailed);
		expect(error.details.detail).toBe("SignatureDoesNotMatch");
		expect(JSON.stringify(error.details)).not.toContain("wrong");
	});

	test("a network failure gives StorageTransportFailed (#331)", async () => {
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			credentials: TEST_CREDENTIALS,
			fetch: async () => {
				throw new TypeError("connect ECONNREFUSED");
			},
		});
		const error = await storage.exists("a").catch((e) => e);
		expect(error).toBeInstanceOf(StorageTransportFailed);
		expect(error.details).toEqual({ backend: "s3", detail: "TypeError" });
	});

	test("a bucket, region or endpoint S3 would not take is refused when declared (#331)", () => {
		const ok = {
			bucket: "uploads",
			region: "us-east-1",
			credentials: TEST_CREDENTIALS,
		};
		for (const options of [
			{ ...ok, bucket: "Uploads" },
			{ ...ok, bucket: "a" },
			{ ...ok, bucket: "a..b" },
			{ ...ok, bucket: "up/loads" },
			{ ...ok, region: "US East" },
			{ ...ok, endpoint: "ftp://x" },
			{ ...ok, endpoint: "https://x.example/path" },
			{ ...ok, endpoint: "https://user:pass@x.example" },
			{ ...ok, endpoint: "not a url" },
			{ ...ok, credentials: {} },
		]) {
			expect(
				() => s3Storage(options as never),
				JSON.stringify(options),
			).toThrow(InvalidStorageDeclaration);
		}
	});

	test("the default endpoint is the region's (#331)", async () => {
		const urls: string[] = [];
		const storage = s3Storage({
			bucket: "uploads",
			region: "eu-west-1",
			credentials: TEST_CREDENTIALS,
			fetch: async (url) => {
				urls.push(url);
				return new Response(null, { status: 404 });
			},
		});
		await storage.exists("a/b-c_d.e");
		expect(urls).toEqual([
			"https://uploads.s3.eu-west-1.amazonaws.com/a/b-c_d.e",
		]);
	});
});

describe("s3Storage, before it is a promise", () => {
	test("an empty session token is absent, in requests and presigned URLs (#485)", async () => {
		const sent: Record<string, string>[] = [];
		const s3 = fakeS3();
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			endpoint: "http://localhost:9000",
			forcePathStyle: true,
			credentials: { ...TEST_CREDENTIALS, sessionToken: "" },
			fetch: (url, init) => {
				sent.push(init?.headers as Record<string, string>);
				return s3.fetch(url, init);
			},
		});

		await storage.put("t.txt", new Blob(["x"]));

		expect(Object.keys(sent[0] ?? {})).not.toContain("x-amz-security-token");
		expect(await storage.url("t.txt")).not.toContain("X-Amz-Security-Token");
	});

	test.each([
		["us-east-1", "https://uploads.s3.us-east-1.amazonaws.com/a"],
		["cn-north-1", "https://uploads.s3.cn-north-1.amazonaws.com.cn/a"],
	])("the default endpoint of %s (#485)", async (region, start) => {
		const storage = s3Storage({
			bucket: "uploads",
			region,
			credentials: TEST_CREDENTIALS,
		});
		expect(await storage.url("a")).toStartWith(start);
	});
});
