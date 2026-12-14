import { describe, expect, it, test } from "bun:test";
import { InvalidStorageRequest } from "@afora/storage";
import { memoryStorage, storageContract } from "@afora/storage/testing";

storageContract(
	{ describe, it, expect },
	{ name: "memoryStorage", create: memoryStorage },
);

test("memoryStorage keeps a copy: changing what get gave changes nothing stored (#331)", async () => {
	const storage = memoryStorage();
	const bytes = new Uint8Array([1, 2, 3]);
	await storage.put("a.bin", new Blob([bytes]));
	bytes[0] = 9;
	const first = new Uint8Array(
		await ((await storage.get("a.bin")) as Blob).arrayBuffer(),
	);
	first[1] = 9;
	const second = new Uint8Array(
		await ((await storage.get("a.bin")) as Blob).arrayBuffer(),
	);
	expect([...second]).toEqual([1, 2, 3]);
	expect(storage.keys()).toEqual(["a.bin"]);
	expect(await storage.url("a.bin")).toBeUndefined();
});

test("a content type with a character outside printable ASCII is refused, as a header could not carry it signed (#331)", async () => {
	const storage = memoryStorage();
	for (const contentType of [
		'text/plain; name="é"',
		'text/plain; x="\u2028"',
	]) {
		await expect(
			storage.put("a.txt", new Blob(["x"]), { contentType }),
		).rejects.toBeInstanceOf(InvalidStorageRequest);
	}
	expect(
		(
			await storage.put("a.txt", new Blob(["x"]), {
				contentType: 'text/plain; name="a b"',
			})
		).contentType,
	).toBe('text/plain; name="a b"');
});
