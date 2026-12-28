// Repository calls of afora alone, for #177 ("no measurable regression" of the
// Proxy on a frozen repository). `bun repository.ts` prints ns per call;
// `compare.ts` is to time it head against base (limit COMPARE_LIMIT). Every
// store has a FIXED size: `create` on the in-memory provider slows as the
// store grows (about 70 us to 350 us over a few thousand rows), so a row that
// creates would measure the size of the store, not the repository. Rows here
// either read, or change an entity in place (the store keeps its size).
import { bench, run, summary } from "mitata";

/** The afora module the rows are built from: the source, or a build of a checkout (typed as the source). */
type Afora = typeof import("../src/index.ts");

/** The size of the store of every row: never grows while a row runs. */
export const STORE_SIZE = 1000;

/** The application of the rows, built from `afora`. */
function appOf(afora: Afora) {
	const {
		applicationOf,
		blueprintOf,
		entityOf,
		inMemoryProvider,
		repositoryOf,
		useCaseOf,
	} = afora;
	class Item extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string, count: ctx.integer })),
		{ name: "Item" },
	) {}
	const Items = repositoryOf({
		entity: Item,
		actions: ["create", "findById", "update"],
	});

	class FindItem extends useCaseOf({
		name: "FindItem",
		blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
		response: blueprintOf((ctx) => ({ title: ctx.string })),
		dependencies: { items: Items },
	}) {
		override async execute() {
			const item = await this.dependencies.items.findById(this.input.id);
			return { title: item?.title ?? "" };
		}
	}

	const app = applicationOf({
		name: "bench",
		entities: { Item },
		repositories: { Items },
		useCases: { FindItem },
		provider: inMemoryProvider(),
	});
	return { app, Item, FindItem };
}

/** Fills the store to STORE_SIZE, once, and answers the id each row uses. */
async function seed({ app, Item }: ReturnType<typeof appOf>): Promise<string> {
	let id = "";
	for (let index = 0; index < STORE_SIZE; index++) {
		const item = await app.repositories.Items.create(
			new Item({ title: `item ${index}`, count: index }),
		);
		if (index === STORE_SIZE / 2) id = item.id;
	}
	return id;
}

/** The rows, by the name `compare.ts` reports, built from `afora` (the source by default). */
export async function repositoryRows(
	afora: Afora,
): Promise<Record<string, () => Promise<unknown>>> {
	const built = appOf(afora);
	const { app, FindItem } = built;
	const id = await seed(built);
	const { Items: items } = app.repositories;
	return {
		"afora Repository.findById": () => items.findById(id),
		// Same entity read and written back: the store keeps its size.
		"afora Repository.update": async () => {
			const item = await items.findById(id);
			if (item) return items.update(item);
		},
		// Routes the call through the view of the use case.
		"afora UseCase findById": () => app.run(FindItem, { id }),
	};
}

/** The best time of a row, in ns per call, and the time of each round. */
export type TimedRow = { best: number; rounds: number[] };

/** The calls of a row awaited one after another for `ms`, in ns per call. */
async function timeOf(
	call: () => Promise<unknown>,
	ms: number,
): Promise<number> {
	const start = performance.now();
	const end = start + ms;
	let calls = 0;
	while (performance.now() < end) {
		for (let index = 0; index < 100; index++) await call();
		calls += 100;
	}
	return ((performance.now() - start) * 1e6) / calls;
}

/**
 * Times each row of each side after a warm-up, in `rounds` rounds: by side,
 * then by row name, the best and each round. The sides of a row are timed back
 * to back, and in the other order on every other round.
 */
export async function timeRows(
	sides: Record<string, Record<string, () => Promise<unknown>>>,
	rounds = 9,
	ms = 100,
): Promise<Record<string, Record<string, TimedRow>>> {
	const timed: Record<string, Record<string, TimedRow>> = {};
	const names = new Set<string>();
	for (const [side, rows] of Object.entries(sides)) {
		timed[side] = {};
		for (const [name, call] of Object.entries(rows)) {
			await timeOf(call, 300);
			names.add(name);
			timed[side][name] = { best: Number.POSITIVE_INFINITY, rounds: [] };
		}
	}
	const order = Object.keys(sides);
	for (let round = 0; round < rounds; round++) {
		for (const name of names) {
			for (const side of round % 2 ? order.toReversed() : order) {
				const call = sides[side]?.[name];
				const row = timed[side]?.[name];
				if (!call || !row) continue;
				const time = await timeOf(call, ms);
				row.rounds.push(time);
				row.best = Math.min(row.best, time);
			}
		}
	}
	return timed;
}

if (import.meta.main) {
	const rows = await repositoryRows(await import("../src/index.ts"));
	summary(() => {
		for (const [name, run] of Object.entries(rows)) bench(name, run);
	});
	await run();
}
