// Repository calls of afora alone, for #177 ("no measurable regression" of the
// Proxy on a frozen repository). `bun repository.ts` prints ns per call;
// `compare.ts` is to time it head against base (limit COMPARE_LIMIT). Every
// store has a FIXED size: `create` on the in-memory provider slows as the
// store grows (about 70 us to 350 us over a few thousand rows), so a row that
// creates would measure the size of the store, not the repository. Rows here
// either read, or change an entity in place (the store keeps its size).
import { bench, run, summary } from "mitata";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../src/index.ts";

/** The size of the store of every row: never grows while a row runs. */
export const STORE_SIZE = 1000;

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

/** Fills the store to STORE_SIZE, once, and answers the id each row uses. */
async function seed(): Promise<string> {
	let id = "";
	for (let index = 0; index < STORE_SIZE; index++) {
		const item = await app.repositories.Items.create(
			new Item({ title: `item ${index}`, count: index }),
		);
		if (index === STORE_SIZE / 2) id = item.id;
	}
	return id;
}

/** The rows, by the name `compare.ts` reports. */
export async function repositoryRows() {
	const id = await seed();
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

if (import.meta.main) {
	const rows = await repositoryRows();
	summary(() => {
		for (const [name, run] of Object.entries(rows)) bench(name, run);
	});
	await run();
}
