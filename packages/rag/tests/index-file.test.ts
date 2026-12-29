import { describe, expect, test } from "bun:test";
import {
	BrokenIndex,
	type ChunkIndex,
	IndexLocked,
	indexFileOf,
	UnknownIndexFormat,
} from "@afora/rag/experimental";
import { memoryFiles } from "./memory-files";

const index: ChunkIndex = {
	format: 1,
	embedder: "m",
	dimensions: 3,
	chunks: [
		{
			id: "a",
			hash: "h",
			chunk: { id: "a", kind: "entity", name: "a", text: "Ação", refs: [] },
			vector: [1, -0.5, 0.25],
		},
	],
};
const PATH = ".afora/rag/index.json";

describe("the index file", () => {
	test("is not there before it is written (#400)", async () => {
		const file = indexFileOf(memoryFiles(), { path: PATH, pid: 1 });
		expect(await file.read()).toBeUndefined();
	});

	test("gives back what was written, vectors as little-endian base64 (#400)", async () => {
		const files = memoryFiles();
		const file = indexFileOf(files, { path: PATH, pid: 1 });
		await file.write(index);
		expect(await file.read()).toEqual(index);
		const written = JSON.parse(files.all.get(PATH) as string);
		expect(written.chunks[0].vector).toBe("AACAPwAAAL8AAIA+");
		expect([...files.all.keys()]).toEqual([PATH]);
	});

	test("keeps the old file whole when the writer dies (#400)", async () => {
		const files = memoryFiles();
		await indexFileOf(files, { path: PATH, pid: 1 }).write(index);
		const before = files.all.get(PATH);
		const dying = indexFileOf(
			{
				...files,
				rename: () => {
					throw new Error("killed");
				},
			},
			{ path: PATH, pid: 2 },
		);
		await expect(dying.write({ ...index, chunks: [] })).rejects.toThrow(
			"killed",
		);
		expect(files.all.get(PATH)).toBe(before as string);
	});

	test("refuses a format it does not know, and says what to run (#400)", async () => {
		const files = memoryFiles({ [PATH]: '{"format":2,"chunks":[]}' });
		const read = indexFileOf(files, { path: PATH, pid: 1 }).read();
		await expect(read).rejects.toThrow(UnknownIndexFormat);
		await expect(read).rejects.toThrow("afora rag index --force");
	});

	test("never reads a part of a broken file (#400)", async () => {
		for (const text of [
			'{"format":1,"chunks":[{"id"',
			'{"format":1}',
			'{"chunks":[]}',
			'{"format":1,"chunks":[{"id":"a"}]}',
			'{"format":1,"embedder":"m","dimensions":3,"chunks":[{"id":"a","hash":"h","chunk":{"id":"a","kind":"k","name":"n","text":"t","refs":[]},"vector":"AACAPw=="}]}',
			"null",
			// a number that is not one, and an infinite one
			'{"format":1,"embedder":"m","dimensions":1,"chunks":[{"id":"a","hash":"h","chunk":{"id":"a","kind":"k","name":"n","text":"t","refs":[]},"vector":"AADAfw=="}]}',
			'{"format":1,"embedder":"m","dimensions":1,"chunks":[{"id":"a","hash":"h","chunk":{"id":"a","kind":"k","name":"n","text":"t","refs":[]},"vector":"AACAfw=="}]}',
		]) {
			const files = memoryFiles({ [PATH]: text });
			const read = indexFileOf(files, { path: PATH, pid: 1 }).read();
			await expect(read).rejects.toThrow(BrokenIndex);
			await expect(read).rejects.toThrow("afora rag index --force");
		}
	});

	test("lets one writer in at a time (#400)", async () => {
		const files = memoryFiles({}, () => true);
		const first = indexFileOf(files, { path: PATH, pid: 1 });
		const second = indexFileOf(files, { path: PATH, pid: 2 });
		const lock = await first.lock();
		await expect(second.lock()).rejects.toThrow(IndexLocked);
		await lock.release();
		await (await second.lock()).release();
		expect([...files.all.keys()]).toEqual([]);
	});

	test("takes over the lock of a writer that is gone or too old (#400)", async () => {
		let time = 0;
		const alive = new Set([1, 2, 3]);
		const files = memoryFiles({}, (pid) => alive.has(pid));
		const writer = (pid: number) =>
			indexFileOf(files, { path: PATH, pid, now: () => time });
		await writer(1).lock();
		alive.delete(1);
		const second = await writer(2).lock();
		time += 11 * 60_000;
		await writer(3).lock();
		// the one that was taken over must not remove the lock of the next
		await second.release();
		expect([...files.all.keys()]).toEqual([`${PATH}.lock`]);
	});

	test("stays fresh while it is refreshed (#400)", async () => {
		let time = 0;
		const files = memoryFiles({}, () => true);
		const writer = (pid: number) =>
			indexFileOf(files, { path: PATH, pid, now: () => time });
		const lock = await writer(1).lock();
		time += 9 * 60_000;
		await lock.refresh();
		time += 9 * 60_000;
		await expect(writer(2).lock()).rejects.toThrow(IndexLocked);
	});

	test("lets one of two writers take over a lock left behind (#400)", async () => {
		const files = memoryFiles({}, (pid) => pid !== 9);
		const writer = (pid: number, over = files) =>
			indexFileOf(over, { path: PATH, pid });
		await writer(9).lock();
		// the second takes it over between the read and the take of the first
		let first = true;
		const slow = writer(1, {
			...files,
			read: async (path) => {
				const text = await files.read(path);
				if (first) {
					first = false;
					await writer(2).lock();
				}
				return text;
			},
		});
		await expect(slow.lock()).rejects.toThrow(IndexLocked);
		expect(JSON.parse(files.all.get(`${PATH}.lock`) as string).pid).toBe(2);
		expect([...files.all.keys()]).toEqual([`${PATH}.lock`]);
	});

	test("says to stop to a writer whose lock was taken (#400)", async () => {
		let time = 0;
		const files = memoryFiles({}, () => true);
		const writer = (pid: number) =>
			indexFileOf(files, { path: PATH, pid, now: () => time });
		const lock = await writer(1).lock();
		time += 11 * 60_000;
		await writer(2).lock();
		await expect(lock.refresh()).rejects.toThrow(IndexLocked);
	});
});
