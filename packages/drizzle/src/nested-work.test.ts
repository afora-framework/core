import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryUniqueViolation,
	repositoryOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle } from "drizzle-orm/pglite";
import {
	type DrizzleDatabase,
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note" },
) {}

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, number: ctx.sequence() })),
	{ name: "Ticket", unique: ["title"] },
) {}

class Tag extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Tag", unique: ["title"] },
) {}

const client = new PGlite();
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const TABLES = `
	DROP TABLE IF EXISTS tags; DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS tickets; DROP TABLE IF EXISTS afora_sequences;
	CREATE TABLE tags (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text UNIQUE);
	CREATE TABLE notes (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text CHECK (title <> 'refused'));
	CREATE TABLE tickets (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text UNIQUE, number bigint);
	CREATE TABLE afora_sequences (counter text PRIMARY KEY, value bigint NOT NULL);
`;

const tablesOf = (dialect: "postgres" | "sqlite") => ({
	Note: drizzleTableOf(Note, { dialect, name: "notes" }),
	Tag: drizzleTableOf(Tag, { dialect, name: "tags" }),
	Ticket: drizzleTableOf(Ticket, { dialect, name: "tickets" }),
	afora_sequences: drizzleSequencesTable(dialect),
});

const postgres = async (
	transactions: "lazy" | "eager",
	db: unknown = drizzle(client),
) => {
	await client.exec(TABLES);
	return drizzleProvider({
		db: db as DrizzleDatabase,
		transactions,
		tables: tablesOf("postgres"),
	});
};

const PROVIDERS = {
	"PGlite, lazy": () => postgres("lazy"),
	"PGlite, eager": () => postgres("eager"),
	"bun:sqlite": async () => {
		const db = new Database(":memory:");
		db.exec(TABLES);
		return drizzleProvider({
			db: drizzleSqlite(db),
			tables: tablesOf("sqlite"),
		});
	},
};

const notes = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Note, provider, actions: ["create", "findMany"] });
const tickets = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Ticket, provider, actions: ["create", "findMany"] });
const tags = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Tag, provider, actions: ["create", "count"] });
const titles = async (provider: IRepositoryProvider) =>
	(await notes(provider).findMany()).map(({ title }) => title).sort();
const within = <Result>(
	provider: IRepositoryProvider,
	run: (tx: IRepositoryProvider) => Promise<Result>,
): Promise<Result> =>
	(provider.transaction as NonNullable<typeof provider.transaction>)(run);
const errorOf = (work: Promise<unknown>) =>
	work.then(
		() => undefined,
		(error: Error) => error.message,
	);

for (const [name, open] of Object.entries(PROVIDERS)) {
	describe(`work beside a nested transaction, with ${name}`, () => {
		it("SEC-80: of two that overlap, only what the failed one wrote is undone", async () => {
			for (const [bad, good] of [
				[30, 5],
				[5, 30],
			] as const) {
				const provider = await open();
				await within(provider, async (tx) => {
					const failing = errorOf(
						within(tx, async (inner) => {
							await notes(inner).create({ title: "undone" });
							await sleep(bad);
							throw new Error("inner");
						}),
					);
					await sleep(2);
					await within(tx, async (inner) => {
						await notes(inner).create({ title: "kept" });
						await sleep(good);
					});
					expect(await failing).toBe("inner");
				});
				expect(await titles(provider)).toEqual(["kept"]);
			}
		});

		it("SEC-80: its work may use the scope around, and that is undone with it", async () => {
			const provider = await open();
			await within(provider, async (tx) => {
				await notes(tx).create({ title: "before" });
				const error = await errorOf(
					within(tx, async (inner) => {
						await notes(inner).create({ title: "undone" });
						await notes(tx).create({ title: "undone, asked around" });
						await within(tx, (deep) =>
							notes(deep).create({ title: "undone, nested around" }),
						);
						expect(await titles(tx)).toHaveLength(4);
						throw new Error("inner");
					}),
				);
				expect(error).toBe("inner");
				await within(tx, async () => {
					await notes(tx).create({ title: "after" });
				});
			});
			expect(await titles(provider)).toEqual(["after", "before"]);
		});

		it("SEC-80: a create with a sequence that fails in it undoes only itself", async () => {
			const provider = await open();
			await within(provider, async (tx) => {
				await tickets(tx).create({ title: "taken" });
				await errorOf(
					within(tx, async (inner) => {
						await notes(inner).create({ title: "undone" });
						await errorOf(tickets(tx).create({ title: "taken" }));
						throw new Error("inner");
					}),
				);
				await tickets(tx).create({ title: "next" });
			});
			expect(await titles(provider)).toEqual([]);
			const numbers = (await tickets(provider).findMany()).map(
				({ title, number }) => `${title}:${number}`,
			);
			expect(numbers.sort()).toEqual(["next:2", "taken:1"]);
		});

		it("SEC-80: one left open does not hold back the end, nor what waits for it", async () => {
			const provider = await open();
			let left: Promise<unknown> = Promise.resolve();
			let waiting: Promise<unknown> = Promise.resolve();
			await within(provider, async (tx) => {
				const wrote = Promise.withResolvers<void>();
				left = errorOf(
					within(tx, async (inner) => {
						await notes(inner).create({ title: "left" });
						wrote.resolve();
						await new Promise(() => {});
					}),
				);
				await wrote.promise;
				waiting = notes(tx).create({ title: "waiting" });
				await sleep(2);
			});
			expect(await left).toContain("has ended");
			await waiting;
			expect(await titles(provider)).toEqual(["waiting"]);
		});
	});
}

describe("a synchronous SQLite database", () => {
	it("SEC-81: what is asked of the root inside a transaction runs after it", async () => {
		const provider = await PROVIDERS["bun:sqlite"]();
		let outside: Promise<unknown> = Promise.resolve();
		const error = await errorOf(
			within(provider, async (tx) => {
				await notes(tx).create({ title: "undone" });
				outside = notes(provider).create({ title: "outside" });
				await sleep(2);
				throw new Error("refused");
			}),
		);
		expect(error).toBe("refused");
		await outside;
		await within(provider, (tx) => notes(tx).create({ title: "next" }));
		expect(await titles(provider)).toEqual(["next", "outside"]);
	});
});

describe("a transaction the database aborted", () => {
	/** A database that commits as `pg` does: an answer that is a rollback is no error. */
	const quiet = () => {
		const db = drizzle(client);
		return new Proxy(db, {
			get(target, key) {
				if (key !== "transaction") return Reflect.get(target, key, target);
				return async (work: (tx: unknown) => Promise<unknown>) => {
					await client.exec("BEGIN");
					try {
						const result = await work(db);
						await client.exec("COMMIT");
						return result;
					} catch (error) {
						await client.exec("ROLLBACK");
						throw error;
					}
				};
			},
		});
	};

	for (const transactions of ["lazy", "eager"] as const) {
		it(`rejects with the error that aborted it, with ${transactions}`, async () => {
			const provider = await postgres(transactions, quiet());
			const error = await errorOf(
				within(provider, async (tx) => {
					await notes(tx).create({ title: "lost" });
					await errorOf(notes(tx).create({ title: "refused" }));
				}),
			);
			expect(error).toContain("violates check constraint");
			expect(await titles(provider)).toEqual([]);
		});

		it(`rejects with the unique violation that aborted it, with ${transactions}`, async () => {
			const provider = await postgres(transactions, quiet());
			// Both read that the title is free before either writes it.
			const work = within(provider, async (tx) => {
				const results = await Promise.allSettled([
					tags(tx).create({ title: "same" }),
					tags(tx).create({ title: "same" }),
				]);
				expect(results.map(({ status }) => status).sort()).toEqual([
					"fulfilled",
					"rejected",
				]);
			});
			await expect(work).rejects.toBeInstanceOf(RepositoryUniqueViolation);
			expect(await tags(provider).count()).toBe(0);
		});

		it(`commits after a failure that aborts nothing, with ${transactions}`, async () => {
			const provider = await postgres(transactions, quiet());
			await within(provider, async (tx) => {
				const refused = await errorOf(
					notes(tx).findMany({ orderBy: { gone: "asc" } } as never),
				);
				expect(refused).toBeDefined();
				await notes(tx).create({ title: "kept" });
			});
			expect(await titles(provider)).toEqual(["kept"]);
		});
	}
});
