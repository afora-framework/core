import { afterAll, describe, expect, it, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	InvalidStorageDeclaration,
	InvalidStorageKey,
	StorageTransportFailed,
} from "@afora/storage";
import { localStorage } from "@afora/storage/std";
import { storageContract } from "@afora/storage/testing";
import { recorded } from "../../../tests/support/record";

const base = mkdtempSync(join(tmpdir(), "afora-storage-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let made = 0;
const fresh = () => join(base, `root-${made++}`);

storageContract(recorded("storage-local", { describe, it, expect }), {
	name: "localStorage",
	create: () => localStorage({ directory: fresh() }),
});

describe("localStorage", () => {
	test("touches no disk until it is used, then makes the directory (#331)", async () => {
		const directory = fresh();
		const storage = localStorage({ directory });
		expect(existsSync(directory)).toBe(false);
		await storage.put("a/b.txt", new Blob(["hi"]), {
			contentType: "text/plain",
		});
		expect(readFileSync(join(directory, "a", "b.txt"), "utf8")).toBe("hi");
	});

	test("a symbolic link inside the directory that points outside is refused, for every method (#331)", async () => {
		const directory = fresh();
		const outside = fresh();
		mkdirSync(directory, { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.txt"), "outside");
		symlinkSync(outside, join(directory, "escape"), "dir");
		symlinkSync(join(outside, "secret.txt"), join(directory, "secret.txt"));
		const storage = localStorage({ directory });

		for (const key of [
			"escape/secret.txt",
			"escape/new.txt",
			"escape/deeper/x.txt",
		]) {
			await expect(storage.put(key, new Blob(["x"]))).rejects.toBeInstanceOf(
				InvalidStorageKey,
			);
			await expect(storage.get(key)).rejects.toBeInstanceOf(InvalidStorageKey);
			await expect(storage.exists(key)).rejects.toBeInstanceOf(
				InvalidStorageKey,
			);
			await expect(storage.delete(key)).rejects.toBeInstanceOf(
				InvalidStorageKey,
			);
		}
		await expect(storage.get("secret.txt")).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		await expect(storage.exists("secret.txt")).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		await expect(
			storage.put("secret.txt", new Blob(["overwritten"])),
		).rejects.toBeInstanceOf(InvalidStorageKey);
		// Nothing outside was read, written or made.
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("outside");
		expect(readdirSync(outside)).toEqual(["secret.txt"]);
		const error = await storage.get("escape/secret.txt").catch((e) => e);
		expect(error.details.reason).toContain("symbolic link");
	});

	test("a symbolic link that stays inside the directory is followed (#331)", async () => {
		const directory = fresh();
		mkdirSync(join(directory, "real"), { recursive: true });
		symlinkSync(join(directory, "real"), join(directory, "alias"), "dir");
		const storage = localStorage({ directory });
		await storage.put("alias/a.txt", new Blob(["via link"]));
		expect(await (await storage.get("real/a.txt"))?.text()).toBe("via link");
	});

	test("a directory that is itself reached through a link (/tmp on macOS) works (#331)", async () => {
		const target = fresh();
		mkdirSync(target, { recursive: true });
		const link = fresh();
		symlinkSync(target, link, "dir");
		const storage = localStorage({ directory: link });
		await storage.put("x.txt", new Blob(["ok"]));
		expect(await (await storage.get("x.txt"))?.text()).toBe("ok");
	});

	test("writes go through a temporary file and a rename: none is left, and a reader sees a whole file (#331)", async () => {
		const directory = fresh();
		const storage = localStorage({ directory });
		const big = new Uint8Array(1 << 20).fill(7);
		await storage.put("f.bin", new Blob(["small"]));
		const writes = Array.from({ length: 5 }, () =>
			storage.put("f.bin", new Blob([big])),
		);
		const reads = Array.from({ length: 5 }, () => storage.get("f.bin"));
		for (const read of await Promise.all(reads)) {
			expect([5, big.length]).toContain(read?.size as number);
		}
		await Promise.all(writes);
		expect(
			readdirSync(directory).filter((name) => name.startsWith(".afora-tmp")),
		).toEqual([]);
		expect((await storage.get("f.bin"))?.size).toBe(big.length);
	});

	test("the content type is kept beside the files, under a name no key can have (#331)", async () => {
		const directory = fresh();
		const storage = localStorage({ directory });
		await storage.put("p.png", new Blob([new Uint8Array([1])]), {
			contentType: "image/png",
		});
		expect(readdirSync(directory).sort()).toEqual([".afora-meta", "p.png"]);
		expect((await storage.get("p.png"))?.type).toBe("image/png");
		await storage.delete("p.png");
		expect(readdirSync(join(directory, ".afora-meta"))).toEqual([]);
	});

	test("a key under a file is refused, and a key that is a directory is not an object (#331)", async () => {
		const storage = localStorage({ directory: fresh() });
		await storage.put("a", new Blob(["file"]));
		await expect(storage.put("a/b", new Blob(["x"]))).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		expect(await storage.get("a/b")).toBeUndefined();
		await storage.put("d/e", new Blob(["x"]));
		expect(await storage.get("d")).toBeUndefined();
		expect(await storage.exists("d")).toBe(false);
		await expect(storage.put("d", new Blob(["x"]))).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
	});

	test("a disk that refuses throws StorageTransportFailed with the code (#331)", async () => {
		if (process.platform === "win32" || process.getuid?.() === 0) return;
		const directory = fresh();
		mkdirSync(join(directory, "locked"), { recursive: true });
		const { chmodSync } = await import("node:fs");
		chmodSync(join(directory, "locked"), 0o500);
		try {
			const error = await localStorage({ directory })
				.put("locked/x.txt", new Blob(["x"]))
				.catch((e) => e);
			expect(error).toBeInstanceOf(StorageTransportFailed);
			expect(error.details).toEqual({ backend: "local", detail: "EACCES" });
		} finally {
			chmodSync(join(directory, "locked"), 0o700);
		}
	});

	test("keys that differ only in case are two files, on a disk that ignores case too (#331)", async () => {
		const directory = fresh();
		const storage = localStorage({ directory });
		await storage.put("a/X.png", new Blob(["PNG"]), {
			contentType: "image/png",
		});
		await storage.put("a/x.png", new Blob(["text"]), {
			contentType: "text/plain",
		});
		const upper = await storage.get("a/X.png");
		expect(await upper?.text()).toBe("PNG");
		expect(upper?.type).toBe("image/png");
		expect(await (await storage.get("a/x.png"))?.text()).toBe("text");
		// An upper-case letter is `_` and the letter on disk, `_` is `__`.
		expect(readdirSync(join(directory, "a")).sort()).toEqual([
			"_x.png",
			"x.png",
		]);
		await storage.put("My_Dir/f", new Blob(["y"]));
		expect(readFileSync(join(directory, "_my___dir", "f"), "utf8")).toBe("y");
		// A segment that grows past 255 characters on disk is refused.
		await expect(
			storage.put("A".repeat(200), new Blob(["z"])),
		).rejects.toBeInstanceOf(InvalidStorageKey);
	});

	test("a .afora-meta that is a symbolic link is refused: no content type is written or read outside (#331)", async () => {
		const directory = fresh();
		const outside = fresh();
		mkdirSync(directory, { recursive: true });
		mkdirSync(outside, { recursive: true });
		symlinkSync(outside, join(directory, ".afora-meta"), "dir");
		const storage = localStorage({ directory });
		await expect(
			storage.put("k.txt", new Blob(["x"]), { contentType: "text/plain" }),
		).rejects.toBeInstanceOf(StorageTransportFailed);
		expect(readdirSync(outside)).toEqual([]);
		await expect(storage.get("k.txt")).resolves.toBeUndefined();
	});

	test("a directory that is not a path is refused when declared (#331)", () => {
		expect(() => localStorage({ directory: "" })).toThrow(
			InvalidStorageDeclaration,
		);
		expect(() => localStorage({} as unknown as { directory: string })).toThrow(
			InvalidStorageDeclaration,
		);
	});
});
