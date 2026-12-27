import {
	afterEach,
	describe,
	expect,
	it,
	mock,
	setSystemTime,
	test,
} from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	memoryLogProvider,
	memoryTracer,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import {
	InvalidStorageDeclaration,
	InvalidStorageKey,
	InvalidStorageRequest,
	MAX_UPLOAD_EXPIRES_IN,
	type SignedUpload,
	Storage,
	type StorageService,
	StorageTransportFailed,
	type StorageWithUploads,
	storageOf,
} from "@afora/storage";
import { localStorage, s3Storage } from "@afora/storage/std";
import {
	memoryStorage,
	storageContract,
	UNSAFE_KEYS,
} from "@afora/storage/testing";
import { fakeS3, TEST_CREDENTIALS } from "./fixtures/s3-server";

const PNG = { contentType: "image/png", bytes: 5 };
const five = new TextEncoder().encode("12345");

const setup = (endpoint?: string) => {
	const server = fakeS3();
	const storage = s3Storage({
		bucket: "uploads",
		region: "us-east-1",
		credentials: TEST_CREDENTIALS,
		fetch: server.fetch,
		...(endpoint === undefined ? {} : { endpoint }),
	});
	const send = (
		{ url, method, headers }: SignedUpload,
		body: Uint8Array = five,
		extra: Record<string, string> = {},
	) =>
		server.fetch(url, {
			method,
			headers: { ...headers, ...extra },
			body: body as Uint8Array<ArrayBuffer>,
		});
	const sign = async (key: string, options = {}) =>
		(await storage.uploadUrl(key, { ...PNG, ...options })) as SignedUpload;
	return { server, storage, send, sign };
};

afterEach(() => setSystemTime());

describe("uploadUrl of s3Storage", () => {
	test("a matching body is stored; another length or content type is refused (#487)", async () => {
		const { server, storage, send, sign } = setup();
		const upload = await sign("a.png");
		expect((await send(upload, five.slice(1))).status).toBe(403);
		expect((await send(upload, new Uint8Array(6))).status).toBe(403);
		const html = { "content-type": "text/html" };
		expect((await send(upload, five, html)).status).toBe(403);
		expect(server.objects.size).toBe(0);
		expect((await send(upload)).status).toBe(200);
		expect(await storage.stat("a.png")).toEqual({ key: "a.png", ...PNG });
	});

	test("the URL cannot replace the object, before or after it was accepted (#487)", async () => {
		const { storage, send, sign } = setup();
		const [first, second] = [await sign("a.png"), await sign("a.png")];
		await send(first);
		for (const upload of [first, second]) {
			expect((await send(upload, new Uint8Array(5))).status).toBe(412);
		}
		const { "if-none-match": _, ...unconditional } = first.headers;
		expect((await send({ ...first, headers: unconditional })).status).toBe(403);
		expect(await (await storage.get("a.png"))?.text()).toBe("12345");
	});

	test("an expired URL is refused (#487)", async () => {
		const { server, send, sign } = setup();
		const upload = await sign("a.png", { expiresIn: 60 });
		setSystemTime(new Date(Date.now() + 62_000));
		expect((await send(upload)).status).toBe(403);
		expect(server.objects.size).toBe(0);
	});

	test("the headers are those the client sends, without the length a browser sets itself (#487)", async () => {
		const upload = await setup().sign("a.png");
		expect(upload.method).toBe("PUT");
		expect(upload.headers).toEqual({
			"content-type": "image/png",
			"if-none-match": "*",
		});
		expect(new URL(upload.url).searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;content-type;host;if-none-match",
		);
	});

	test("on an endpoint that is not Amazon's, a condition no copy meets is signed too (#487)", async () => {
		const { send, sign } = setup("https://account.r2.cloudflarestorage.com");
		const upload = await sign("a.png");
		expect(upload.headers["x-amz-copy-source-if-match"]).toBe('"none"');
		expect((await send(upload)).status).toBe(200);
		// A host that only looks like Amazon's gets it as well.
		const other = await setup("https://s3.notamazonaws.com").sign("a.png");
		expect(other.headers["x-amz-copy-source-if-match"]).toBe('"none"');
	});

	test("every unsafe key, size, type and lifetime is refused before anything is signed (#487)", async () => {
		const credentials = mock(() => TEST_CREDENTIALS);
		const storage = s3Storage({
			bucket: "uploads",
			region: "auto",
			credentials,
		});
		for (const [key] of UNSAFE_KEYS) {
			await expect(storage.uploadUrl(key, PNG)).rejects.toBeInstanceOf(
				InvalidStorageKey,
			);
		}
		for (const refused of [
			{ expiresIn: MAX_UPLOAD_EXPIRES_IN + 1 },
			{ bytes: 5 * 1024 ** 3 + 1 },
			{ contentType: "png" },
		]) {
			await expect(
				storage.uploadUrl("a.png", { ...PNG, ...refused }),
			).rejects.toBeInstanceOf(InvalidStorageRequest);
		}
		await expect(
			storage.uploadUrl("a.png", undefined as never),
		).rejects.toBeInstanceOf(InvalidStorageRequest);
		expect(credentials).not.toHaveBeenCalled();
		await storage.uploadUrl("a.png", PNG);
		expect(credentials).toHaveBeenCalledTimes(1);
	});

	test("stat sends a HEAD, tells a Content-Encoding the client added, and throws on another status (#487)", async () => {
		const { server, storage, send, sign } = setup();
		await send(await sign("a.png"), five, { "content-encoding": "gzip" });
		server.requests.length = 0;
		expect(await storage.stat("a.png")).toEqual({
			key: "a.png",
			...PNG,
			contentEncoding: "gzip",
		});
		expect(server.requests.map(({ method }) => method)).toEqual(["HEAD"]);
		expect(await storage.stat("none.png")).toBeUndefined();
		const denied = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			credentials: TEST_CREDENTIALS,
			fetch: async () => new Response(null, { status: 403 }),
		});
		const error = await denied.stat("a.png").catch((error) => error);
		expect(error).toBeInstanceOf(StorageTransportFailed);
		expect(error.details).toEqual({ backend: "s3", status: 403 });
	});
});

test("the signed URL is in no log line, span or error of an application (#487)", async () => {
	let signature = "";
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: blueprintOf((ctx) => ({ fail: ctx.boolean })),
		response: blueprintOf((ctx) => ({ url: ctx.string })),
		dependencies: { storage: serviceOf<StorageWithUploads>("storage") },
	}) {
		override async execute({ storage } = this.dependencies) {
			const upload = (await storage.uploadUrl("a.png", PNG)) as SignedUpload;
			signature = new URL(upload.url).searchParams.get("X-Amz-Signature") ?? "";
			if (this.input.fail) await storage.stat("a.png");
			return { url: upload.url };
		}
	}
	const log = memoryLogProvider();
	const trace = memoryTracer();
	const app = applicationOf({
		name: "uploads",
		commands: { Files: commandOf({ name: "Files", useCases: { ask: Ask } }) },
		services: {
			storage: () =>
				s3Storage({
					bucket: "uploads",
					region: "us-east-1",
					credentials: TEST_CREDENTIALS,
					fetch: async (url) => {
						throw new Error(url);
					},
				}),
		},
		log: { level: "debug", providers: [log] },
		trace,
	});
	const seen: unknown[] = [];
	for (const fail of [false, true]) {
		await app.commands.Files.run("ask", { fail }).catch((error) => {
			seen.push(Bun.inspect(error), JSON.stringify(error));
		});
		expect(signature).toHaveLength(64);
		expect(log.entries.length).toBeGreaterThan(0);
		expect(trace.spans.map(({ name }) => name)).toContain(
			"service storage.uploadUrl",
		);
		const text = [...seen, Bun.inspect(log.entries, { depth: 20 })]
			.concat(Bun.inspect(trace.spans, { depth: 20 }))
			.join();
		expect(text).not.toContain(signature);
		expect(text).not.toContain("X-Amz-");
	}
	expect(seen).toHaveLength(2);
});

describe("a backend without signed uploads", () => {
	test("memoryStorage and localStorage give undefined, and stat still answers (#487)", async () => {
		const storage = memoryStorage();
		expect(await storage.uploadUrl("a.png", PNG)).toBeUndefined();
		// Nothing is written: the directory is made on the first put.
		const local = localStorage({ directory: "never-made" });
		expect(await local.uploadUrl("a.png", PNG)).toBeUndefined();
		await storage.put("a.png", new Blob([five], { type: "image/png" }));
		expect(await storage.stat("a.png")).toEqual({ key: "a.png", ...PNG });
	});

	test("an uploadUrl or a stat that is not a function is refused (#487)", () => {
		const backend = {
			name: "x",
			put: async () => {},
			get: async () => undefined,
			delete: async () => {},
			exists: async () => false,
		};
		for (const method of ["uploadUrl", "stat"]) {
			expect(() => storageOf({ ...backend, [method]: true })).toThrow(
				InvalidStorageDeclaration,
			);
		}
	});
});

/**
 * A storage as an application wrote it against 27.1, without `storageOf`: its
 * type needs no method that came later.
 */
const writtenFor271 = () => {
	const inner = memoryStorage();
	const storage: StorageService = {
		backend: "own",
		put: (key, body, options) => inner.put(key, body, options),
		get: (key) => inner.get(key),
		delete: (key) => inner.delete(key),
		exists: (key) => inner.exists(key),
		url: (key, options) => inner.url(key, options),
	};
	return storage;
};

storageContract(
	{ describe, it, expect },
	{
		name: "a storage without uploadUrl and stat (#487)",
		create: writtenFor271,
	},
);

test("execute takes a fake written against 27.1, and what storageOf gives has both methods (#487)", async () => {
	class Save extends useCaseOf({
		name: "Save",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ saved: ctx.boolean })),
		dependencies: { storage: Storage },
	}) {
		override async execute({ storage } = this.dependencies) {
			await storage.put("a.txt", new Blob(["a"]));
			return { saved: await storage.exists("a.txt") };
		}
	}
	const inner = memoryStorage();
	const { saved } = await new Save({}).execute({
		storage: {
			backend: "own",
			put: inner.put,
			get: inner.get,
			delete: inner.delete,
			exists: inner.exists,
			url: inner.url,
		},
	});
	expect(saved).toBe(true);

	const wide: StorageWithUploads = inner;
	expect(await wide.stat("a.txt")).toBeDefined();
	// @ts-expect-error a storage may lack the method: a use case has to ask first
	const unchecked = () => writtenFor271().stat("a.txt");
	expect(unchecked).toThrow(TypeError);
});
