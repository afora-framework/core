import type { ServiceFactory, ServiceScope } from "@afora/core";
import { type ContractRunner, serviceContract } from "@afora/core/testing";
import {
	InvalidStorageKey,
	InvalidStorageRequest,
	StorageObjectNotFound,
} from "./exceptions";
import { essenceOf, keyOf } from "./key";
import { getOrThrow } from "./storage";
import type { StorageService, StorageWithUploads } from "./types";

/** What {@link storageContract} takes besides the runner. */
export interface StorageContractSettings<
	Storage extends StorageService = StorageService,
> {
	/** Names the suite: `service contract (<name>)`. */
	readonly name?: string;
	/** The name of the service catalog entry, when `create` is made by `serviceFactoryOf`. */
	readonly use?: string;
	/** Makes a new storage, as an application would bind it. */
	readonly create: ServiceFactory<Storage>;
	/**
	 * Reads each URL the storage gives with `fetch` and checks it gives the
	 * bytes stored, and sends uploads to each URL of `uploadUrl`: for a backend
	 * with signed URLs, run against a real server.
	 * `false` by default (the URL is only checked to be an absolute http one).
	 */
	readonly fetchUrls?: boolean;
	/** What `create` gets besides a silent logger, no context and no principal. */
	readonly scope?: Partial<ServiceScope>;
}

/** The keys every backend must refuse, with what each shows. */
export const UNSAFE_KEYS: readonly (readonly [string, string])[] =
	Object.freeze([
		["../escape.txt", "a `..` segment"],
		["a/../../escape.txt", "a `..` segment inside"],
		["/etc/passwd", "an absolute path"],
		["a\\b.txt", "a backslash"],
		["..\\escape.txt", "a backslash after `..`"],
		["a\u0000b.txt", "NUL"],
		["C:/windows/a.txt", "a drive letter"],
		["a//b.txt", "an empty segment"],
		["a/./b.txt", "a `.` segment"],
		[".hidden", "a segment that starts with a dot"],
		["", "the empty key"],
		[`${"a".repeat(1025)}`, "a key of more than 1024 bytes"],
		["a b.txt", "a space"],
		["nul.txt", "a device name of Windows"],
	]);

/** A failure of the kit, with a message that says what to do. */
class StorageContractFailure extends Error {
	override readonly name = "StorageContractFailure";
}

const fail = (where: string, message: string): never => {
	throw new StorageContractFailure(`"${where}": ${message}`);
};

const nameOf = (error: unknown) =>
	error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Awaits `run` and checks it throws an instance of `type`. */
async function throwsOf(
	expect: ContractRunner["expect"],
	where: string,
	type: abstract new (...args: never[]) => unknown,
	run: () => unknown,
): Promise<void> {
	try {
		await run();
	} catch (error) {
		// Told to the runner, so that a case of refusals alone counts as one that asserted.
		if (error instanceof type) return void expect(true).toBe(true);
		fail(where, `threw ${nameOf(error)}, not ${type.name}.`);
	}
	fail(where, `did not throw ${type.name}.`);
}

/** A prefix of its own for each case, so a shared bucket holds no key of another run. */
function prefixOf(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	return `kit/${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The media type of a blob without its parameters: Bun adds `;charset=utf-8`
 * to a `text/*` type when it makes a Blob, so the parameters are not compared.
 */
const typeOf = (blob: Blob | undefined): string | undefined =>
	blob === undefined ? undefined : essenceOf(blob.type);

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** Whether the storage has `uploadUrl` and `stat`: one written without `storageOf` before them has not. */
const hasUploads = (storage: StorageService): storage is StorageWithUploads =>
	storage.uploadUrl !== undefined && storage.stat !== undefined;

/** Every byte value, twice, so an encoding that changes a byte is seen. */
const ALL_BYTES = (() => {
	const bytes = new Uint8Array(512);
	for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
	return bytes;
})();

/**
 * The contract test kit of a file storage, built on `serviceContract` of
 * `@afora/core/testing`, so the shared service checks run too (a new value
 * per call, nothing leaks between two, errors of the layer `service`). It
 * checks that what is put is got back byte for byte with its content type,
 * that `put` replaces, that `exists` and `delete` agree with `get`, that a
 * missing object is `undefined` (and `StorageObjectNotFound` through
 * `getOrThrow`), that a key of `keyOf` works, that `url` gives `undefined`
 * or an absolute http(s) URL, and that every unsafe key (`..`, an absolute
 * path, a backslash, NUL, too long, and the rest of {@link UNSAFE_KEYS}) is
 * refused with `InvalidStorageKey` by each method. With `fetchUrls`, it also
 * checks that the storage refuses an upload of another size or type, and one
 * to a key that holds an object. Each case writes under a
 * prefix of its own and removes what it wrote, so it can run against a
 * shared bucket.
 *
 * `factory` is the factory alone, or the settings with `use` and
 * `fetchUrls`.
 */
export function storageContract<Storage extends StorageService>(
	runner: ContractRunner,
	factory: ServiceFactory<Storage> | StorageContractSettings<Storage>,
): void {
	const settings: StorageContractSettings<Storage> =
		typeof factory === "function" ? { create: factory } : factory;

	type Case = {
		readonly name: string;
		run(storage: Storage, expect: ContractRunner["expect"]): unknown;
	};
	const cases: Case[] = [
		{
			name: "put gives the key, the size and the content type, and get gives the same bytes and type back (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/hello.txt`;
				const stored = await storage.put(key, new Blob(["hello, storage"]), {
					contentType: "text/plain",
				});
				expect(stored).toEqual({
					key,
					bytes: 14,
					contentType: "text/plain",
				});
				const found = await storage.get(key);
				if (found === undefined) fail("put then get", "get gave nothing.");
				expect(await found?.text()).toBe("hello, storage");
				expect(typeOf(found)).toBe("text/plain");
				await storage.delete(key);
			},
		},
		{
			name: "every byte value comes back unchanged (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/bytes.bin`;
				await storage.put(key, new Blob([ALL_BYTES]));
				const found = await storage.get(key);
				expect(found === undefined ? undefined : await bytesOf(found)).toEqual(
					ALL_BYTES,
				);
				await storage.delete(key);
			},
		},
		{
			name: "an empty object is stored and read back (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/empty`;
				expect((await storage.put(key, new Blob([]))).bytes).toBe(0);
				expect(await storage.exists(key)).toBe(true);
				expect((await storage.get(key))?.size).toBe(0);
				await storage.delete(key);
			},
		},
		{
			name: "the content type is the blob's when none is given, else application/octet-stream (#331)",
			async run(storage, expect) {
				const prefix = prefixOf();
				const typed = await storage.put(
					`${prefix}/a.png`,
					new Blob([new Uint8Array([1])], { type: "image/png" }),
				);
				const untyped = await storage.put(`${prefix}/b`, new Blob(["b"]));
				expect(typed.contentType).toBe("image/png");
				expect(untyped.contentType).toBe("application/octet-stream");
				expect(typeOf(await storage.get(`${prefix}/a.png`))).toBe("image/png");
				expect(typeOf(await storage.get(`${prefix}/b`))).toBe(
					"application/octet-stream",
				);
				await storage.delete(`${prefix}/a.png`);
				await storage.delete(`${prefix}/b`);
			},
		},
		{
			name: "put replaces what was under the key (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/doc.txt`;
				await storage.put(key, new Blob(["first version"]), {
					contentType: "text/plain",
				});
				await storage.put(key, new Blob(["second"]), {
					contentType: "text/csv",
				});
				const found = await storage.get(key);
				expect(await found?.text()).toBe("second");
				expect(typeOf(found)).toBe("text/csv");
				await storage.delete(key);
			},
		},
		{
			name: "keys that differ only in case, or by `_`, are different objects (#331)",
			async run(storage, expect) {
				const prefix = prefixOf();
				const keys = [
					`${prefix}/Photo.png`,
					`${prefix}/photo.png`,
					`${prefix}/_photo.png`,
					`${prefix}/__photo.png`,
				];
				for (const [index, key] of keys.entries()) {
					await storage.put(key, new Blob([`object ${index}`]), {
						contentType: index === 0 ? "image/png" : "text/plain",
					});
				}
				for (const [index, key] of keys.entries()) {
					const found = await storage.get(key);
					if (found === undefined) fail("case", `get gave nothing for ${key}.`);
					expect(await found?.text()).toBe(`object ${index}`);
					expect(typeOf(found)).toBe(index === 0 ? "image/png" : "text/plain");
				}
				for (const key of keys) await storage.delete(key);
			},
		},
		{
			name: "exists and delete agree with get, and delete of a missing key does nothing (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/nested/deeper/file.txt`;
				expect(await storage.exists(key)).toBe(false);
				await storage.put(key, new Blob(["x"]));
				expect(await storage.exists(key)).toBe(true);
				await storage.delete(key);
				expect(await storage.exists(key)).toBe(false);
				expect(await storage.get(key)).toBe(undefined);
				await storage.delete(key);
			},
		},
		{
			name: "a missing key gives undefined, and StorageObjectNotFound through getOrThrow (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/missing.txt`;
				expect(await storage.get(key)).toBe(undefined);
				await throwsOf(
					expect,
					"getOrThrow of a missing key",
					StorageObjectNotFound,
					() => getOrThrow(storage, key),
				);
			},
		},
		{
			name: "a key of keyOf is stored, with the extension of the checked media type (#331)",
			async run(storage, expect) {
				const key = keyOf(prefixOf(), "image/png");
				expect(key.endsWith(".png")).toBe(true);
				await storage.put(key, new Blob([new Uint8Array([137, 80])]), {
					contentType: "image/png",
				});
				expect(await storage.exists(key)).toBe(true);
				await storage.delete(key);
			},
		},
		{
			name: "url gives undefined or an absolute http(s) URL, and refuses an expiresIn out of 1..604800 (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/linked.txt`;
				await storage.put(key, new Blob(["linked"]), {
					contentType: "text/plain",
				});
				const url = await storage.url(key, { expiresIn: 60 });
				if (url !== undefined) {
					const parsed = URL.canParse(url) ? new URL(url) : undefined;
					if (
						parsed === undefined ||
						(parsed.protocol !== "https:" && parsed.protocol !== "http:")
					) {
						fail("url", "url gave something that is not an http(s) URL.");
					}
					if (settings.fetchUrls) {
						const response = await fetch(url);
						expect(response.status).toBe(200);
						expect(await response.text()).toBe("linked");
					}
				}
				for (const expiresIn of [0, -1, 1.5, 604_801, Number.NaN]) {
					await throwsOf(
						expect,
						`url with expiresIn ${expiresIn}`,
						InvalidStorageRequest,
						() => storage.url(key, { expiresIn }),
					);
				}
				await storage.delete(key);
			},
		},
		{
			name: "a body that is not a Blob and a content type with CR or LF are refused with InvalidStorageRequest (#331)",
			async run(storage, expect) {
				const key = `${prefixOf()}/refused.txt`;
				await throwsOf(expect, "put of a string", InvalidStorageRequest, () =>
					storage.put(key, "text" as unknown as Blob),
				);
				await throwsOf(
					expect,
					"put with a CRLF content type",
					InvalidStorageRequest,
					() =>
						storage.put(key, new Blob(["x"]), {
							contentType: "text/plain\r\nX-Injected: 1",
						}),
				);
				await throwsOf(
					expect,
					"put with no media type",
					InvalidStorageRequest,
					() => storage.put(key, new Blob(["x"]), { contentType: "plain" }),
				);
			},
		},
		{
			name: "stat gives the size and the content type, and undefined for a missing key (#487)",
			async run(storage, expect) {
				if (!hasUploads(storage)) return;
				const key = `${prefixOf()}/stat.csv`;
				expect(await storage.stat(key)).toBe(undefined);
				await storage.put(key, new Blob(["a,b,c"]), {
					contentType: "text/csv",
				});
				const found = await storage.stat(key);
				expect(found?.key).toBe(key);
				expect(found?.bytes).toBe(5);
				expect(essenceOf(found?.contentType ?? "")).toBe("text/csv");
				await storage.delete(key);
			},
		},
		{
			name: "uploadUrl gives undefined or a PUT to an absolute http(s) URL, and refuses a type, a size or an expiresIn it cannot sign (#487)",
			async run(storage, expect) {
				if (!hasUploads(storage)) return;
				const key = `${prefixOf()}/sent.txt`;
				const wanted = { contentType: "text/plain", bytes: 4 };
				const upload = await storage.uploadUrl(key, wanted);
				if (upload !== undefined) {
					expect(upload.method).toBe("PUT");
					if (!/^https?:$/.test(new URL(upload.url).protocol)) {
						fail("uploadUrl", "gave something that is not an http(s) URL.");
					}
				}
				for (const [what, refused] of [
					["no media type", { contentType: "plain" }],
					["a CRLF content type", { contentType: "text/plain\r\nX: 1" }],
					["a negative size", { bytes: -1 }],
					["a fraction of a byte", { bytes: 1.5 }],
					["no size", { bytes: undefined as unknown as number }],
					["expiresIn 0", { expiresIn: 0 }],
					["an expiresIn over an hour", { expiresIn: 3601 }],
				] as const) {
					await throwsOf(
						expect,
						`uploadUrl with ${what}`,
						InvalidStorageRequest,
						() => storage.uploadUrl(key, { ...wanted, ...refused }),
					);
				}
			},
		},
		{
			name: "an upload stores the size and type signed, once, and nothing else (#487)",
			async run(storage, expect) {
				if (!settings.fetchUrls || !hasUploads(storage)) return;
				const key = `${prefixOf()}/upload.txt`;
				const upload = await storage.uploadUrl(key, {
					contentType: "text/plain",
					bytes: 5,
				});
				if (upload === undefined) return;
				const { url, method, headers } = upload;
				const send = async (body: string, extra = {}) => {
					const response = await fetch(url, {
						method,
						headers: { ...headers, ...extra },
						body: new TextEncoder().encode(body),
					});
					await response.arrayBuffer();
					return response.ok;
				};
				expect(await send("four")).toBe(false);
				expect(await send("sixsix")).toBe(false);
				expect(await send("fives", { "content-type": "text/html" })).toBe(
					false,
				);
				expect(await storage.exists(key)).toBe(false);
				expect(await send("fives")).toBe(true);
				expect(await send("other")).toBe(false);
				expect(await (await storage.get(key))?.text()).toBe("fives");
				expect(await storage.stat(key)).toEqual({
					key,
					bytes: 5,
					contentType: "text/plain",
				});
				await storage.delete(key);
			},
		},
		{
			name: "every unsafe key is refused with InvalidStorageKey by uploadUrl and stat (#487)",
			async run(storage, expect) {
				if (!hasUploads(storage)) return;
				for (const [key, what] of UNSAFE_KEYS) {
					await throwsOf(
						expect,
						`uploadUrl with ${what}`,
						InvalidStorageKey,
						() =>
							storage.uploadUrl(key, { contentType: "text/plain", bytes: 1 }),
					);
					await throwsOf(expect, `stat with ${what}`, InvalidStorageKey, () =>
						storage.stat(key),
					);
				}
			},
		},
		{
			name: "every unsafe key is refused with InvalidStorageKey by put, get, delete, exists and url (#331)",
			async run(storage, expect) {
				for (const [key, what] of UNSAFE_KEYS) {
					await throwsOf(expect, `put with ${what}`, InvalidStorageKey, () =>
						storage.put(key, new Blob(["x"])),
					);
					await throwsOf(expect, `get with ${what}`, InvalidStorageKey, () =>
						storage.get(key),
					);
					await throwsOf(expect, `delete with ${what}`, InvalidStorageKey, () =>
						storage.delete(key),
					);
					await throwsOf(expect, `exists with ${what}`, InvalidStorageKey, () =>
						storage.exists(key),
					);
					await throwsOf(expect, `url with ${what}`, InvalidStorageKey, () =>
						storage.url(key),
					);
				}
			},
		},
	];

	serviceContract(runner, {
		name: settings.name ?? "storage",
		key: "storage",
		create: settings.create,
		cases,
		failure: (storage) => storage.get("../outside"),
		...(settings.use === undefined ? {} : { use: settings.use }),
		...(settings.scope === undefined ? {} : { scope: settings.scope }),
	});
}
