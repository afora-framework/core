/** `afora rag index` on a temporary project. */
import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexFileOf } from "@afora/rag/experimental";
import type { Io } from "../src/io";
import { nodeFiles, ragIndex } from "../src/rag";
import { run } from "../src/run";
import { sessionOf } from "../src/ui/session";

const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const spec = (fields: Record<string, unknown>, others: object = {}) =>
	JSON.stringify({
		version: 1,
		name: "demo",
		output: { dir: "src/domain" },
		entities: { Note: { fields }, ...others },
	});

/** An embedder that counts, in a file, the texts it is given. */
const embedderModule = (name: string) => `
import { appendFileSync } from "node:fs";
export default {
	name: ${JSON.stringify(name)},
	dimensions: 3,
	embed: async (texts) => {
		appendFileSync(new URL("calls.txt", import.meta.url), texts.length + "\\n");
		return texts.map((text) => [1, text.length, 0]);
	},
};
`;

async function project(files: Record<string, string> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "afora-rag-"));
	dirs.push(dir);
	const all = {
		"afora.json": spec({ title: "string" }, { Tag: { fields: {} } }),
		"embed.mjs": embedderModule("one"),
		"other.mjs": embedderModule("two"),
		...files,
	};
	for (const [name, text] of Object.entries(all)) {
		await writeFile(join(dir, name), text);
	}
	return dir;
}

function memoryIo(cwd: string): Io & { stdout: string; stderr: string } {
	const io = {
		stdout: "",
		stderr: "",
		out: (text: string) => {
			io.stdout += text;
		},
		err: (text: string) => {
			io.stderr += text;
		},
		env: {},
		isTTY: false,
		cwd,
	};
	return io;
}

async function afora(dir: string, ...argv: string[]) {
	const io = memoryIo(dir);
	const code = await run(["rag", "index", ...argv], io);
	return { code, out: io.stdout, err: io.stderr };
}

const indexOf = async (dir: string) =>
	JSON.parse(await readFile(join(dir, ".afora/rag/index.json"), "utf8"));
const embedded = async (dir: string) =>
	(await readFile(join(dir, "calls.txt"), "utf8").catch(() => ""))
		.split("\n")
		.filter(Boolean)
		.map(Number);
const EMBED = ["--embedder", "embed.mjs"];

describe("afora rag index", () => {
	test("embeds the chunks of afora.json, then nothing (#400)", async () => {
		const dir = await project();
		const first = await afora(dir, ...EMBED);
		expect(first.err).toBe("");
		expect(first.code).toBe(0);
		expect(first.out).toContain("embedded 2 chunks, removed 0, kept 0");
		const index = await indexOf(dir);
		expect(index.chunks.map((entry: { id: string }) => entry.id)).toEqual([
			"entity:Note",
			"entity:Tag",
		]);
		const second = await afora(dir, ...EMBED);
		expect(second.out).toContain("embedded 0 chunks, removed 0, kept 2");
		expect(await embedded(dir)).toEqual([2]);
	});

	test("embeds only what changed, and removes what is gone (#400)", async () => {
		const dir = await project();
		await afora(dir, ...EMBED);
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		const after = await afora(dir, ...EMBED);
		expect(after.out).toContain("embedded 1 chunk, removed 1, kept 0");
		expect(await embedded(dir)).toEqual([2, 1]);
	});

	test("embeds everything with another embedder, and says so (#400)", async () => {
		const dir = await project();
		await afora(dir, ...EMBED);
		const other = await afora(dir, "--embedder", "other.mjs");
		expect(other.out).toContain("The embedder or its dimensions changed");
		expect(other.out).toContain("embedded 2 chunks");
		expect((await indexOf(dir)).embedder).toBe("two");
	});

	test("says what --dry-run would do, and does none of it (#400)", async () => {
		const dir = await project();
		const dry = await afora(dir, ...EMBED, "--dry-run");
		expect(dry.code).toBe(0);
		expect(dry.out).toContain("would embed 2 chunks, remove 0, keep 0");
		expect(await embedded(dir)).toEqual([]);
		await expect(stat(join(dir, ".afora"))).rejects.toThrow();
	});

	test("gives one JSON document with --json (#400)", async () => {
		const dir = await project();
		const result = await afora(dir, "--dry-run", "--json");
		expect(JSON.parse(result.out)).toMatchObject({
			command: "rag index",
			ok: true,
			dryRun: true,
			embed: 2,
			remove: 0,
			keep: 0,
			reason: "new",
		});
	});

	test("rebuilds with --force, a broken or unknown index too (#400)", async () => {
		const dir = await project();
		await mkdir(join(dir, ".afora/rag"), { recursive: true });
		for (const text of ["{", '{"format":9,"chunks":[]}']) {
			await writeFile(join(dir, ".afora/rag/index.json"), text);
			const refused = await afora(dir, ...EMBED);
			expect(refused.code).toBe(1);
			expect(refused.err).toContain("afora rag index --force");
			expect(await readFile(join(dir, ".afora/rag/index.json"), "utf8")).toBe(
				text,
			);
			const forced = await afora(dir, ...EMBED, "--force");
			expect(forced.code).toBe(0);
			expect(forced.out).toContain("embedded 2 chunks");
		}
	});

	test("indexes without vectors with no embedder, and drops none unasked (#400)", async () => {
		const dir = await project();
		const lexical = await afora(dir);
		expect(lexical.out).toContain("without vectors");
		expect((await indexOf(dir)).chunks[0].vector).toBeUndefined();
		await afora(dir, ...EMBED);
		const forgot = await afora(dir);
		expect(forgot.code).toBe(1);
		expect(forgot.err).toContain("--embedder");
		expect((await indexOf(dir)).embedder).toBe("one");
	});

	test("keeps the vectors in the store of --vector-store (#400)", async () => {
		const dir = await project({
			"store.mjs": `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const file = new URL("store.json", import.meta.url);
const load = () => existsSync(file) ? JSON.parse(readFileSync(file)) : { ids: [] };
const save = (data) => writeFileSync(file, JSON.stringify(data));
export default () => ({
	identity: async () => load().identity,
	claim: async (identity) => save({ ...load(), identity }),
	upsert: async (items) => save({ ...load(), ids: [...new Set([...load().ids, ...items.map((i) => i.id)])] }),
	search: async () => load().ids.map((id) => ({ id, score: 0, metadata: {} })),
	remove: async (ids) => save({ ...load(), ids: load().ids.filter((id) => !ids.includes(id)) }),
	clear: async () => save({ ids: [] }),
});
`,
		});
		const flags = [...EMBED, "--vector-store", "store.mjs"];
		await afora(dir, ...flags);
		expect((await indexOf(dir)).chunks[0].vector).toBeUndefined();
		await writeFile(join(dir, "afora.json"), spec({ title: "string" }));
		await afora(dir, ...flags);
		expect(JSON.parse(await readFile(join(dir, "store.json"), "utf8"))).toEqual(
			{
				ids: ["entity:Note"],
				identity: { embedder: "one", dimensions: 3 },
			},
		);
		// a store that lost everything is filled again
		await rm(join(dir, "store.json"));
		const again = await afora(dir, ...flags);
		expect(again.out).toContain("embedded 1 chunk");
		// another embedder's store, or another's ids, is left as it is
		const read = () => readFile(join(dir, "store.json"), "utf8");
		const written = await read();
		const other = await afora(
			dir,
			...["--embedder", "other.mjs", "--vector-store", "store.mjs"],
		);
		expect(other.code).toBe(1);
		expect(other.err).toMatch(/"one".*"two".*--force/s);
		expect(await read()).toBe(written);
		await rm(join(dir, ".afora"), { recursive: true });
		const foreign = await afora(dir, ...flags);
		expect(foreign.code).toBe(1);
		expect(foreign.err).toContain("entity:Note");
		expect(foreign.err).toContain("--force");
		expect(await read()).toBe(written);
		expect((await afora(dir, ...flags, "--force")).code).toBe(0);
		const alone = await afora(dir, "--vector-store", "store.mjs");
		expect(alone.code).toBe(2);
	});

	test("reads an application given as file#Export (#400)", async () => {
		const dir = await project({
			"app.mjs":
				'export const App = { describe: () => ({ exceptions: { No: { layer: "use-case" } } }) };\nconsole.log("noise");\n',
		});
		const result = await afora(dir, "app.mjs#App");
		expect(result.err).toBe("");
		expect(
			(await indexOf(dir)).chunks.map((c: { id: string }) => c.id),
		).toEqual(["exception:No"]);
		const missing = await afora(dir, "app.mjs#Nope");
		expect(missing.code).toBe(1);
		expect(missing.err).toContain("Nope");
	});

	test("leaves the index of a spec that does not validate (#400)", async () => {
		const dir = await project();
		await afora(dir);
		await writeFile(join(dir, "afora.json"), spec({ title: "Nothing" }));
		const result = await afora(dir);
		expect(result.code).toBe(1);
		expect(result.err).toContain("Nothing");
		// each issue on its own line, not an escaped newline
		expect(result.err).not.toContain("\\x0a");
		expect((await indexOf(dir)).chunks).toHaveLength(2);
	});

	test("runs again on a change with --watch, and a failure does not end it (#400)", async () => {
		const dir = await project();
		const io = memoryIo(dir);
		const stop = new AbortController();
		const done = ragIndex(
			sessionOf(io, { plain: true, json: false, motion: false }),
			["rag", "index", ...EMBED, "--watch"],
			{ signal: stop.signal, handleSignals: false, debounceMs: 20 },
		);
		const until = async (seen: () => boolean) => {
			for (let at = 0; at < 400 && !seen(); at++) await Bun.sleep(25);
			expect(seen()).toBe(true);
		};
		await until(() => io.stdout.includes("watching"));
		await writeFile(join(dir, "afora.json"), "{");
		await until(() => io.stderr !== "");
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		await until(() => io.stdout.includes("embedded 1 chunk, removed 1"));
		stop.abort();
		expect(await done).toBe(0);
	}, 30_000);

	test("locks for one of two writers, on a real file system (#400)", async () => {
		const dir = await project();
		const winners = async (path: string) => {
			const taken = await Promise.allSettled(
				[process.pid, process.ppid].map((pid) =>
					indexFileOf(nodeFiles, { path, pid }).lock(),
				),
			);
			return taken.filter(({ status }) => status === "fulfilled").length;
		};
		const wrong: string[] = [];
		for (let at = 0; at < 200; at++) {
			const free = await winners(join(dir, `n${at}`, "index.json"));
			// and one left behind by a process that is gone
			const stale = join(dir, `s${at}`, "index.json");
			await nodeFiles.create(`${stale}.lock`, '{"pid":999999999,"at":0}');
			const taken = await winners(stale);
			if (free !== 1 || taken !== 1) wrong.push(`${at}: ${free} ${taken}`);
		}
		expect(wrong).toEqual([]);
	}, 60_000);

	test("renews the lock while a batch is long (#400)", async () => {
		const dir = await project({
			"slow.mjs": `
import { readFileSync, writeFileSync } from "node:fs";
const at = () => JSON.parse(readFileSync(new URL(".afora/rag/index.json.lock", import.meta.url))).at;
export default {
	name: "slow",
	dimensions: 3,
	embed: async (texts) => {
		const before = at();
		await new Promise((done) => setTimeout(done, 300));
		writeFileSync(new URL("ages.txt", import.meta.url), String(at() - before));
		return texts.map(() => [1, 0, 0]);
	},
};
`,
		});
		const io = memoryIo(dir);
		const code = await ragIndex(
			sessionOf(io, { plain: true, json: false, motion: false }),
			["rag", "index", "--embedder", "slow.mjs"],
			{ heartbeatMs: 20 },
		);
		expect(code).toBe(0);
		const renewed = Number(await readFile(join(dir, "ages.txt"), "utf8"));
		expect(renewed).toBeGreaterThan(100);
	});

	test("refuses a run without the store of its index, unless forced (#400)", async () => {
		const dir = await project({
			"store.mjs": `
let identity;
export default {
	identity: async () => identity,
	claim: async (given) => { identity = given; },
	upsert: async () => {},
	search: async () => [],
	remove: async () => {},
	clear: async () => { identity = undefined; },
};
`,
		});
		await afora(dir, ...EMBED, "--vector-store", "store.mjs");
		const read = () => readFile(join(dir, ".afora/rag/index.json"), "utf8");
		const before = await read();
		const without = await afora(dir, ...EMBED);
		expect(without.code).toBe(1);
		expect(without.err).toContain("vector store");
		expect(without.err).toContain("--force");
		expect(await read()).toBe(before);
		expect((await afora(dir, ...EMBED, "--force")).code).toBe(0);
		expect((await indexOf(dir)).store).toBeUndefined();
	});

	test("removes the temporary files a killed run left (#400)", async () => {
		const dir = await project();
		await mkdir(join(dir, ".afora/rag"), { recursive: true });
		for (const name of [
			"index.json.999999999.tmp",
			"index.json.lock.999999999.x.tmp",
			"index.json.lock.999999999.stale",
		]) {
			await writeFile(join(dir, ".afora/rag", name), "");
		}
		await afora(dir);
		expect(await readdir(join(dir, ".afora/rag"))).toEqual(["index.json"]);
	});

	test("refuses a link that leads out of the project (#400)", async () => {
		for (const linked of [".afora", ".afora/rag", ".afora/rag/index.json"]) {
			const dir = await project();
			const out = await project();
			await mkdir(join(dir, linked, ".."), { recursive: true });
			await symlink(
				linked.endsWith(".json") ? join(out, "afora.json") : out,
				join(dir, linked),
			);
			const before = await readdir(out);
			const result = await afora(dir);
			expect(result.code).toBe(1);
			expect(result.err).toContain("outside the project");
			expect(await readdir(out)).toEqual(before);
		}
	});

	const fakeWatcher = () =>
		Object.assign(new EventEmitter(), { close: () => {} });
	const watched = (
		dir: string,
		flags: string[],
		options: Parameters<typeof ragIndex>[2],
	) => {
		const io = memoryIo(dir);
		const done = ragIndex(
			sessionOf(io, { plain: true, json: false, motion: false }),
			["rag", "index", ...flags, "--watch"],
			{ handleSignals: false, ...options },
		);
		const ready = async () => {
			while (!io.stdout.includes("watching")) await Bun.sleep(10);
		};
		return { io, done, ready };
	};

	test("says why and ends when it can watch no more (#400)", async () => {
		const watcher = fakeWatcher();
		const run = watched(await project(), [], { watch: () => watcher });
		await run.ready();
		watcher.emit("error", new Error("too many open files"));
		expect(await run.done).toBe(1);
		expect(run.io.stderr).toContain("too many open files");
	});

	test("ends after the run in progress when stopped (#400)", async () => {
		const dir = await project({
			"slow.mjs": `export default { name: "s", dimensions: 3, embed: async (texts) => {
	await new Promise((done) => setTimeout(done, 200));
	return texts.map(() => [1, 0, 0]);
} };`,
		});
		let changed = () => {};
		const stop = new AbortController();
		const run = watched(dir, ["--embedder", "slow.mjs"], {
			signal: stop.signal,
			debounceMs: 1,
			watch: (_root, listener) => {
				changed = () => listener("change", "afora.json");
				return fakeWatcher();
			},
		});
		await run.ready();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		changed();
		await Bun.sleep(100);
		stop.abort();
		await run.done;
		expect(run.io.stdout).toContain("embedded 1 chunk, removed 1");
	});

	test("does not run again for what a run of its own wrote (#400)", async () => {
		const dir = await project({
			// writes a file of its own in the project on every claim
			"store.mjs": `
import { appendFileSync } from "node:fs";
export default {
	identity: async () => undefined,
	claim: async () => appendFileSync(new URL("store.json", import.meta.url), "x"),
	upsert: async () => {},
	search: async () => [],
	remove: async () => {},
	clear: async () => {},
};
`,
		});
		const stop = new AbortController();
		const run = watched(dir, [...EMBED, "--vector-store", "store.mjs"], {
			signal: stop.signal,
			debounceMs: 20,
		});
		await run.ready();
		await Bun.sleep(800);
		stop.abort();
		await run.done;
		expect(await readFile(join(dir, "store.json"), "utf8")).toBe("x");
	});

	test("does not try again a failed run until the declarations change (#400)", async () => {
		const dir = await project({
			"store.mjs": `
import { appendFileSync } from "node:fs";
export default {
	identity: async () => undefined,
	claim: async () => appendFileSync(new URL("store.json", import.meta.url), "x"),
	upsert: async () => { throw new Error("store is down"); },
	search: async () => [],
	remove: async () => {},
	clear: async () => {},
};
`,
		});
		const stop = new AbortController();
		const run = watched(dir, [...EMBED, "--vector-store", "store.mjs"], {
			signal: stop.signal,
			debounceMs: 20,
		});
		await run.ready();
		await Bun.sleep(800);
		stop.abort();
		await run.done;
		expect(await readFile(join(dir, "store.json"), "utf8")).toBe("x");
	});

	test("forces only the first run of a watch (#400)", async () => {
		const dir = await project();
		let changed = () => {};
		const stop = new AbortController();
		const run = watched(dir, [...EMBED, "--force"], {
			signal: stop.signal,
			debounceMs: 1,
			watch: (_root, listener) => {
				changed = () => listener("change", "afora.json");
				return fakeWatcher();
			},
		});
		await run.ready();
		await writeFile(join(dir, "afora.json"), spec({ title: "text" }));
		changed();
		while (!run.io.stdout.includes("removed 1")) await Bun.sleep(10);
		stop.abort();
		await run.done;
		expect(run.io.stdout).toContain("embedded 1 chunk, removed 1");
	}, 5000);
});
