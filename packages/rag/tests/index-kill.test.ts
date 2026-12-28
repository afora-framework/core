/**
 * A run killed at each of its calls, to the model, the store and the files, in
 * turn: whatever runs next must leave what a run that was never killed leaves.
 */
import { describe, expect, test } from "bun:test";
import {
	applyIndex,
	type Chunk,
	type Embedder,
	indexFileOf,
	planIndex,
	type VectorStore,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";
import { memoryFiles } from "./memory-files";

const PATH = ".afora/rag/index.json";

const chunk = (id: string, text = `text of ${id}`): Chunk => ({
	id,
	kind: "entity",
	name: id,
	text,
	refs: [],
});
const rest = Array.from({ length: 66 }, (_, at) =>
	chunk(`r${String(at).padStart(2, "0")}`),
);
// A, then B: `a` changed, `b` gone, `c` new, and more than one batch
const A = [chunk("a"), chunk("b"), chunk("d"), ...rest];
const B = [
	chunk("a", "changed"),
	chunk("c"),
	chunk("d"),
	...rest.map((c) => chunk(c.id, "again")),
];

interface World {
	readonly disk: ReturnType<typeof memoryFiles>;
	identity?: { embedder: string; dimensions: number };
	readonly rows: Map<string, number[]>;
}

const world = (): World => ({ disk: memoryFiles(), rows: new Map() });

interface Run {
	readonly chunks: Chunk[];
	readonly store: boolean;
	readonly force?: boolean;
	readonly model?: string;
}

/** Calls until the one that kills; `after` says it took effect first. */
interface Kill {
	left: number;
	readonly after: boolean;
	dead: boolean;
}

function killing<T extends object>(target: T, kill: Kill | undefined): T {
	if (!kill) return target;
	return Object.fromEntries(
		Object.entries(target).map(([name, method]) => [
			name,
			typeof method !== "function" || name === "alive"
				? method
				: async (...args: unknown[]) => {
						if (kill.dead) throw new Error("killed");
						const now = --kill.left === 0;
						if (now && !kill.after) kill.dead = true;
						if (kill.dead) throw new Error("killed");
						const result = await method(...args);
						if (now) {
							kill.dead = true;
							throw new Error("killed");
						}
						return result;
					},
		]),
	) as T;
}

const storeOf = (w: World): VectorStore => ({
	identity: async () => w.identity,
	claim: async (identity) => {
		if (w.identity && w.identity.embedder !== identity.embedder) {
			throw new Error("another embedder");
		}
		w.identity = identity;
	},
	upsert: async (items) => {
		for (const item of items) w.rows.set(item.id, item.vector);
	},
	search: async () =>
		[...w.rows.keys()].map((id) => ({ id, score: 0, metadata: {} })),
	remove: async (ids) => {
		for (const id of ids) w.rows.delete(id);
	},
	clear: async () => {
		w.rows.clear();
		w.identity = undefined;
	},
});

/** One run as `afora rag index` makes it. */
async function run(w: World, given: Run, kill?: Kill) {
	const fake = fakeEmbedder();
	const embedder: Embedder = killing(
		{
			name: given.model ?? fake.name,
			dimensions: fake.dimensions,
			embed: fake.embed.bind(fake),
		},
		kill,
	);
	const store = given.store ? killing(storeOf(w), kill) : undefined;
	const file = indexFileOf(killing(w.disk, kill), { path: PATH, pid: 1 });
	const lock = await file.lock();
	try {
		// forced, what can be read still says which ids are its own
		let index = given.force
			? await file.read().catch(() => undefined)
			: await file.read();
		if (store && !(await store.identity())) index = undefined;
		const plan = await planIndex({
			chunks: given.chunks,
			index,
			embedder,
			force: given.force,
			external: given.store,
		});
		await applyIndex(plan, {
			embedder,
			store,
			save: (next) => file.write(next),
		});
	} finally {
		await lock.release().catch(() => {});
	}
}

/** What the file and the store hold, in an order of their own. */
async function stateOf(w: World, store: boolean) {
	const index = await indexFileOf(w.disk, { path: PATH, pid: 1 }).read();
	return {
		index: {
			...index,
			chunks: [...(index?.chunks ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)),
		},
		rows: store ? [...w.rows].sort(([a], [b]) => (a < b ? -1 : 1)) : [],
		identity: store ? w.identity : undefined,
	};
}

/** The state after `runs`, none of them killed. */
async function clean(runs: Run[]) {
	const w = world();
	for (const given of runs) await run(w, given);
	return stateOf(w, runs.at(-1)?.store === true);
}

/**
 * Kills `killed`, after `before`, at each of its calls, then runs `next`; gives
 * the points where the state is not that of the runs without the killed one.
 */
async function sweep(before: Run[], killed: Run, next: Run) {
	const expected = await clean([...before, killed, next]);
	const wrong: string[] = [];
	for (const after of [false, true]) {
		for (let point = 1; ; point++) {
			const w = world();
			for (const given of before) await run(w, given);
			const kill: Kill = { left: point, after, dead: false };
			await run(w, killed, kill).catch(() => {});
			if (!kill.dead) break;
			// the process is gone, and its lock is taken over
			try {
				await run(w, next);
				expect(await stateOf(w, next.store)).toEqual(expected);
			} catch (error) {
				wrong.push(
					`${after ? "after" : "at"} call ${point}: ${(error as Error).message.slice(0, 80)}`,
				);
			}
		}
	}
	return wrong;
}

describe("a killed run", () => {
	for (const store of [true, false]) {
		const where = store ? "in a store" : "in the file";
		const a = { chunks: A, store };
		const b = { chunks: B, store };

		test(`is made good by the next one, vectors ${where} (#400)`, async () => {
			expect(await sweep([a], b, b)).toEqual([]);
		});

		test(`is made good when the project goes back, vectors ${where} (#400)`, async () => {
			expect(await sweep([a], b, a)).toEqual([]);
		});

		test(`is made good when it was the first, vectors ${where} (#400)`, async () => {
			expect(await sweep([], a, a)).toEqual([]);
			expect(await sweep([], b, a)).toEqual([]);
		});

		test(`is made good when it was forced, vectors ${where} (#400)`, async () => {
			const forced = { ...b, force: true };
			expect(await sweep([a], forced, forced)).toEqual([]);
			expect(await sweep([a], forced, a)).toEqual([]);
		});

		test(`is made good when it changed the model, vectors ${where} (#400)`, async () => {
			const other = { ...b, model: "other", force: true };
			expect(await sweep([a], other, other)).toEqual([]);
		});
	}

	test("is made good when the store had lost everything (#400)", async () => {
		const a = { chunks: A, store: true };
		const expected = await clean([a]);
		const wrong: number[] = [];
		for (let point = 1; ; point++) {
			const w = world();
			await run(w, a);
			w.rows.clear();
			w.identity = undefined;
			const kill: Kill = { left: point, after: true, dead: false };
			await run(w, a, kill).catch(() => {});
			if (!kill.dead) break;
			await run(w, a);
			if (!Bun.deepEquals(await stateOf(w, true), expected)) wrong.push(point);
		}
		expect(wrong).toEqual([]);
	});
});
