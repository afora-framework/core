import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, repositoryOf, Serial } from "@afora/core";
import type {
	IRepositoryProvider,
	MigrationJournal,
	MigrationJournalEntry,
	RepositoryContext,
	SchemaPlan,
} from "@afora/core/adapters";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { drizzleProvider, drizzleTableOf } from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ firstTitle: ctx.string })),
	{ name: "Note" },
) {}
class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Ticket", id: Serial },
) {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const tables = {
	Note: drizzleTableOf(Note, { dialect: "sqlite", name: "notes" }),
	Ticket: drizzleTableOf(Ticket, { dialect: "sqlite", name: "tickets" }),
};

/** Its columns are named by the casing of the database. */
const snake = sqliteTable("snake", {
	id: text().primaryKey(),
	createdAt: text(),
	updatedAt: text(),
	deletedAt: text(),
	firstTitle: text(),
});

const open = () => {
	const client = new Database(":memory:");
	client.exec(`
		CREATE TABLE notes (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "firstTitle" text);
		CREATE TABLE tickets (id integer PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text);
	`);
	return client;
};

/** Two providers over one client. */
const PAIRS = {
	"one Drizzle database": () => {
		const db = drizzle(open());
		return [
			drizzleProvider({ db, tables }),
			drizzleProvider({ db, tables }),
		] as const;
	},
	"two Drizzle databases of one client": () => {
		const client = open();
		return [
			drizzleProvider({ db: drizzle(client), tables }),
			drizzleProvider({ db: drizzle(client), tables }),
		] as const;
	},
};

const notes = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Note, provider, actions: ["create", "findMany"] });
const tickets = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Ticket, provider, actions: ["create", "findMany"] });
const titles = async (provider: IRepositoryProvider) =>
	(await notes(provider).findMany()).map((note) => note.firstTitle).sort();
const within = <Result>(
	provider: IRepositoryProvider,
	run: (tx: IRepositoryProvider) => Promise<Result>,
): Promise<Result> =>
	(provider.transaction as NonNullable<typeof provider.transaction>)(run);
const outcomeOf = (work: Promise<unknown>) =>
	Promise.race([
		work.then(
			() => "done",
			(error: Error) => error.message,
		),
		sleep(1000).then(() => "hung"),
	]);

for (const [name, pair] of Object.entries(PAIRS)) {
	describe(`SEC-106: two providers over ${name} share its transactions`, () => {
		it("a write through one stays out of the transaction of the other", async () => {
			const [one, two] = pair();
			const wrote = Promise.withResolvers<void>();
			const failing = outcomeOf(
				within(one, async (tx) => {
					await notes(tx).create({ firstTitle: "undone" });
					wrote.resolve();
					await sleep(10);
					throw new Error("refused");
				}),
			);
			await wrote.promise;
			await notes(two).create({ firstTitle: "kept" });
			expect(await failing).toBe("refused");
			expect(await titles(two)).toEqual(["kept"]);
		});

		it("transactions of both run one after the other", async () => {
			const [one, two] = pair();
			const work = (provider: IRepositoryProvider, firstTitle: string) =>
				outcomeOf(
					within(provider, async (tx) => {
						await notes(tx).create({ firstTitle });
						await sleep(5);
					}),
				);
			expect(
				await Promise.all([work(one, "a"), work(two, "b"), work(one, "c")]),
			).toEqual(["done", "done", "done"]);
			expect(await titles(one)).toEqual(["a", "b", "c"]);
		});

		it("what the work of a transaction asks of the other runs in it", async () => {
			const [one, two] = pair();
			const run = (fail: boolean) =>
				outcomeOf(
					within(one, async (tx) => {
						await notes(tx).create({ firstTitle: "a" });
						await notes(two).create({ firstTitle: "b" });
						await tickets(two).create({ title: "t" });
						expect(await titles(two)).toEqual(["a", "b"]);
						if (fail) throw new Error("refused");
					}),
				);
			expect(await run(true)).toBe("refused");
			expect(await titles(one)).toEqual([]);
			expect(await tickets(one).findMany()).toHaveLength(0);
			expect(await run(false)).toBe("done");
			expect(await titles(one)).toEqual(["a", "b"]);
			expect((await tickets(one).findMany()).map((t) => t.id)).toEqual([1]);
		});

		it("a transaction of the other, begun in one, is nested in it", async () => {
			const [one, two] = pair();
			expect(
				await outcomeOf(
					within(one, async (tx) => {
						await notes(tx).create({ firstTitle: "a" });
						const inner = within(two, async (nested) => {
							await notes(nested).create({ firstTitle: "undone" });
							await notes(one).create({ firstTitle: "undone too" });
							throw new Error("inner");
						});
						expect(await outcomeOf(inner)).toBe("inner");
						await within(two, (nested) =>
							notes(nested).create({ firstTitle: "b" }),
						);
					}),
				),
			).toBe("done");
			expect(await titles(one)).toEqual(["a", "b"]);
		});

		it("work that outlives the transaction takes a turn of its own", async () => {
			const [one, two] = pair();
			let later: Promise<unknown> = Promise.resolve();
			await within(one, async (tx) => {
				await notes(tx).create({ firstTitle: "a" });
				later = sleep(5).then(() => notes(two).create({ firstTitle: "late" }));
			});
			expect(await outcomeOf(later)).toBe("done");
			expect(await titles(one)).toEqual(["a", "late"]);
		});
	});
}

describe("SEC-106: migrate and the journal take turns with a transaction", () => {
	class Item extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string, rank: ctx.optional.integer })),
		{ name: "Item" },
	) {}
	const plan = {
		entity: "Item",
		destructive: false,
		changes: [
			{
				entity: "Item",
				key: "rank",
				change: "added-optional",
				class: "automatic",
				satisfied: true,
				destructive: false,
			},
		],
	} as SchemaPlan;
	const context = {
		entity: Item,
		name: "ItemRepository",
		unique: ["id"],
		indexes: {},
		env: {},
	} as unknown as RepositoryContext;
	const entry = {
		entity: "Item",
		checksum: "one",
		plan,
		appliedAt: "2026-01-01T00:00:00.000Z",
	} as unknown as MigrationJournalEntry;
	const setup = () => {
		const client = new Database(":memory:");
		client.run(
			`CREATE TABLE "item" (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)`,
		);
		return {
			client,
			provider: drizzleProvider({
				db: drizzle(client),
				tables: { Item: drizzleTableOf(Item, { dialect: "sqlite" }) },
				migrations: "apply",
			}),
		};
	};
	type Migrate = NonNullable<IRepositoryProvider["migrate"]>;

	it("what they write stays out of one that is undone", async () => {
		const { client, provider } = setup();
		const journal = provider.journal as MigrationJournal;
		const opened = Promise.withResolvers<void>();
		const failing = outcomeOf(
			within(provider, async () => {
				opened.resolve();
				await sleep(10);
				throw new Error("refused");
			}),
		);
		await opened.promise;
		await (provider.migrate as Migrate)(context, plan);
		await journal.record(entry);
		expect(await failing).toBe("refused");
		expect(await journal.applied("Item", "one")).toBe(true);
		expect(
			client.query("SELECT name FROM pragma_table_info('item')").all(),
		).toContainEqual({ name: "rank" });
	});

	it("they run where the runtime cannot tell the transaction that asks", async () => {
		// In a process of its own: what the runtime has is looked up once.
		const script = `
			process.getBuiltinModule = () => undefined;
			const { Database } = await import("bun:sqlite");
			const { blueprintOf, entityOf } = await import("@afora/core");
			const { drizzle } = await import("drizzle-orm/bun-sqlite");
			const { drizzleProvider, drizzleTableOf } = await import("./src/index.ts");
			class Item extends entityOf(blueprintOf((ctx) => ({ title: ctx.string })), { name: "Item" }) {}
			const client = new Database(":memory:");
			client.run('CREATE TABLE items (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)');
			const provider = drizzleProvider({
				db: drizzle(client),
				tables: { Item: drizzleTableOf(Item, { dialect: "sqlite", name: "items" }) },
				migrations: "apply",
			});
			const context = { entity: Item, name: "ItemRepository", unique: ["id"], indexes: {}, env: {} };
			const work = provider.transaction(async () => {
				await provider.migrate(context, { entity: "Item", changes: [], destructive: false });
				return provider.journal.applied("Item", "one");
			});
			console.log(await Promise.race([work, Bun.sleep(1000).then(() => "hung")]));
			process.exit(0);
		`;
		const child = Bun.spawn([process.execPath, "-e", script], {
			cwd: `${import.meta.dir}/..`,
			stderr: "pipe",
		});
		const [out, error] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect(error).toBe("");
		expect(out.trim()).toBe("false");
	}, 20_000);

	it("a journal undone with the transaction it was made in is made again", async () => {
		const { provider } = setup();
		const journal = provider.journal as MigrationJournal;
		expect(
			await outcomeOf(
				within(provider, async () => {
					await journal.record(entry);
					throw new Error("refused");
				}),
			),
		).toBe("refused");
		expect(await journal.applied("Item", "one")).toBe(false);
		await journal.record(entry);
		expect(await journal.applied("Item", "one")).toBe(true);
	});
});

describe("SEC-106: each provider keeps its own Drizzle database", () => {
	it("a nested transaction names the columns with its casing", async () => {
		const client = new Database(":memory:");
		client.exec(`
			CREATE TABLE notes (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "firstTitle" text);
			CREATE TABLE snake (id text PRIMARY KEY, created_at text, updated_at text, deleted_at text, first_title text);
		`);
		const one = drizzleProvider({ db: drizzle(client), tables });
		const two = drizzleProvider({
			db: drizzle(client, { casing: "snake_case" }),
			tables: { Note: snake },
		});
		await within(one, async (tx) => {
			await notes(tx).create({ firstTitle: "a" });
			await within(two, async (nested) => {
				await notes(nested).create({ firstTitle: "b" });
			});
			expect(await titles(two)).toEqual(["b"]);
		});
		expect(await titles(one)).toEqual(["a"]);
	});
});
