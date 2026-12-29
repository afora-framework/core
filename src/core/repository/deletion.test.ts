import { expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

class Item extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	{ unique: ["email"] },
) {}
const actions = [
	"create",
	"delete",
	"count",
	"findById",
	"findByEmail",
	"findManyByName",
] as const;

test("hard is the default and physically removes destroyed entities", async () => {
	const provider = inMemoryProvider();
	const Items = repositoryOf({ entity: Item, actions, provider });
	const item = await Items.create({ name: "a", email: "a@example.com" });
	expect(await Items.delete(item)).toBe(item);
	expect(item.isDeleted).toBe(true);
	expect(await Items.count()).toBe(0);
	await Items.create({ name: "a", email: "a@example.com" });
});

test("soft deletion persists timestamps and hides rows from every read", async () => {
	const provider = inMemoryProvider();
	const Items = repositoryOf({
		entity: Item,
		actions,
		provider,
		deletion: "soft",
	});
	const Raw = repositoryOf({
		entity: Item,
		actions,
		provider,
		deletion: "hard",
	});
	const item = await Items.create({ name: "a", email: "a@example.com" });
	const alive = await Items.create({ name: "a", email: "b@example.com" });
	const deleted = await Items.delete(item.id);
	expect(deleted.isDeleted).toBe(true);
	expect((await Raw.findById(item.id))?.deletedAt).toBe(deleted.deletedAt);
	expect(await Raw.count()).toBe(2);
	expect(await Items.count()).toBe(1);
	expect(await Items.findById(item.id)).toBeUndefined();
	expect(await Items.findByEmail(item.email)).toBeUndefined();
	expect((await Items.findManyByName("a")).map((entry) => entry.id)).toEqual([
		alive.id,
	]);
	await expect(Items.delete(item.id)).rejects.toMatchObject({
		name: "RepositoryEntityNotFound",
	});
	await expect(
		Items.create({ name: "a", email: "a@example.com" }),
	).rejects.toMatchObject({ name: "RepositoryUniqueViolation" });
	await Items.delete(alive);
	expect(alive.isDeleted).toBe(true);
	expect(await Items.count()).toBe(0);
});

test("restore brings a soft-deleted entity back, by entity or id", async () => {
	const provider = inMemoryProvider();
	const Items = repositoryOf({
		entity: Item,
		actions: [...actions, "restore"],
		provider,
		deletion: "soft",
	});
	const item = await Items.create({ name: "a", email: "a@example.com" });
	await Items.delete(item);
	expect(await Items.findById(item.id)).toBeUndefined();

	const restored = await Items.restore(item.id);
	expect(restored).not.toBe(item);
	expect(restored.isDeleted).toBe(false);
	expect(restored.deletedAt).toBeUndefined();
	expect(restored.email).toBe("a@example.com");
	expect((await Items.findById(item.id))?.isDeleted).toBe(false);
	expect(await Items.count()).toBe(1);

	// by the deleted entity, and again for one that is alive
	await Items.delete(restored);
	expect((await Items.restore(restored)).isDeleted).toBe(false);
	expect((await Items.restore(item.id)).id).toBe(item.id);
	await expect(
		Items.restore("0190a6a0-0000-7000-8000-000000000001"),
	).rejects.toMatchObject({ name: "RepositoryEntityNotFound" });
});

test("restore needs soft deletion, and findOne and update of the provider", () => {
	expect(() => repositoryOf({ entity: Item, actions: ["restore"] })).toThrow(
		'"restore" needs deletion to be "soft".',
	);
	expect(() =>
		repositoryOf({
			entity: Item,
			actions: ["restore"],
			deletion: "soft",
			provider: {
				...inMemoryProvider(),
				update: undefined,
			} as unknown as IRepositoryProvider,
		}),
	).toThrow(InvalidRepositoryDeclaration);
});

test("soft actions require update and findOne, without requiring remove", async () => {
	const memory = inMemoryProvider();
	const provider = {
		...memory,
		remove: undefined,
	} as unknown as IRepositoryProvider;
	const Items = repositoryOf({
		entity: Item,
		actions,
		deletion: "soft",
		provider,
	});
	const item = await Items.create({ name: "a", email: "a@example.com" });
	await Items.delete(item);
	expect(await Items.count()).toBe(0);
	expect(() =>
		repositoryOf({
			entity: Item,
			actions: ["delete"],
			deletion: "soft",
			provider: {
				...memory,
				update: undefined,
			} as unknown as IRepositoryProvider,
		}),
	).toThrow(InvalidRepositoryDeclaration);
	expect(() =>
		repositoryOf({
			entity: Item,
			actions: ["count"],
			deletion: "soft",
			provider: {
				...memory,
				count: undefined,
			} as unknown as IRepositoryProvider,
		}),
	).toThrow(InvalidRepositoryDeclaration);
	expect(() =>
		repositoryOf({ entity: Item, actions, deletion: "invalid" as "soft" }),
	).toThrow(InvalidRepositoryDeclaration);
});

test("soft-deleted references still load, deleted", async () => {
	const memory = inMemoryProvider();
	const provider = memory;
	const Items = repositoryOf({
		entity: Item,
		actions,
		provider,
		deletion: "soft",
	});
	class Holder extends entityOf(blueprintOf(() => ({ item: Item }))) {}
	const Holders = repositoryOf({
		entity: Holder,
		actions: ["create", "findById"],
		relations: [Items],
		provider,
	});
	const item = await Items.create({ name: "a", email: "a@example.com" });
	const holder = await Holders.create({ item });
	expect((await Holders.findById(holder.id))?.item.id).toBe(item.id);
	await Items.delete(item);
	const loaded = (await Holders.findById(holder.id))?.item;
	expect(loaded?.id).toBe(item.id);
	expect(loaded?.isDeleted).toBe(true);
	expect(await Items.findById(item.id)).toBeUndefined();
});

test("application binding preserves deletion mode and describes it", async () => {
	const Items = repositoryOf({ entity: Item, actions, deletion: "soft" });
	const App = applicationOf({
		name: "soft",
		entities: { Item },
		repositories: { Items },
		provider: inMemoryProvider(),
	});
	expect(App.describe().repositories.Items?.deletion).toBe("soft");
	const item = await App.repositories.Items.create({
		name: "a",
		email: "a@example.com",
	});
	await App.repositories.Items.delete(item);
	expect(await App.repositories.Items.count()).toBe(0);
	expect(await App.repositories.Items.findById(item.id)).toBeUndefined();
});

test.each([false, true])(
	"a rejected row stays deleted (#913)",
	async (versioned) => {
		class Row extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ versioned },
		) {}
		const provider = inMemoryProvider();
		let stored: Record<string, unknown> | undefined;
		let updates = 0;
		let outdated = false;
		const Rows = repositoryOf({
			entity: Row,
			actions: ["create", "delete", "restore"],
			deletion: "soft",
			provider: {
				...provider,
				// the row as an older version of the class left it
				findOne: async (context, query) => {
					const found = await provider.findOne?.(context, query);
					stored =
						found === undefined || !outdated ? found : { ...found, gone: 1 };
					return stored as typeof found;
				},
				update: async (context, data, options) => {
					updates += 1;
					await provider.update?.(context, data, options);
				},
			},
		});
		const row = await Rows.create({ name: "a" });
		await Rows.delete(row.id);
		updates = 0;
		outdated = true;
		await expect(Rows.restore(row.id)).rejects.toMatchObject({
			name: "InvalidRepositoryData",
		});
		expect(updates).toBe(0);
		expect(stored?.deletedAt).toBeDefined();
	},
);

test("a missing relation writes nothing (#913)", async () => {
	const provider = inMemoryProvider();
	const Items = repositoryOf({
		entity: Item,
		actions,
		provider,
		deletion: "hard",
	});
	class Holder extends entityOf(blueprintOf(() => ({ item: Item }))) {}
	let updates = 0;
	const Holders = repositoryOf({
		entity: Holder,
		actions: ["create", "delete", "restore"],
		relations: [Items],
		deletion: "soft",
		provider: {
			...provider,
			update: async (context, data, options) => {
				updates += 1;
				await provider.update?.(context, data, options);
			},
		},
	});
	const item = await Items.create({ name: "a", email: "a@example.com" });
	const holder = await Holders.create({ item });
	await Holders.delete(holder.id);
	await Items.delete(item);
	updates = 0;
	await expect(Holders.restore(holder.id)).rejects.toMatchObject({
		name: "InvalidRepositoryData",
	});
	expect(updates).toBe(0);
});

test("restore gives the version it wrote (#913)", async () => {
	class Row extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{ versioned: true },
	) {}
	const Rows = repositoryOf({
		entity: Row,
		actions: ["create", "delete", "restore", "findById"],
		deletion: "soft",
	});
	const row = await Rows.create({ name: "a" });
	await Rows.delete(row.id);
	const restored = await Rows.restore(row.id);
	expect(restored.version).toBe((await Rows.findById(row.id))?.version);
});
