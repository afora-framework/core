import { Database } from "bun:sqlite";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
} from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle } from "drizzle-orm/pglite";
import {
	type DrizzleDatabase,
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note", unique: ["title"] },
) {}

const client = new PGlite();
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => client.close());

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What reached the database, in order: the statements, and the begin of each transaction. */
const sent: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (error: unknown) => unhandled.push(error);
let round = 0;

const table = (name: string) =>
	drizzleTableOf(Note, { dialect: "postgres", name });

beforeEach(() => {
	process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
	await sleep(0);
	process.off("unhandledRejection", onUnhandled);
	expect(unhandled.splice(0)).toEqual([]);
});

/**
 * A provider over a table of its own. `around` stands for the `transaction`
 * of the database, to make a driver that fails.
 */
async function setup(
	options: Partial<DrizzleProviderOptions> = {},
	around?: (
		begin: (work: (tx: unknown) => Promise<unknown>) => Promise<unknown>,
		work: (tx: unknown) => Promise<unknown>,
	) => Promise<unknown>,
) {
	const name = `lazy_${++round}`;
	await client.exec(
		`CREATE TABLE ${name} (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text UNIQUE)`,
	);
	const db = drizzle(client, {
		logger: {
			logQuery: (query) => {
				sent.push(query.split(" ").slice(0, 2).join(" ").toLowerCase());
			},
		},
	});
	const begin = db.transaction.bind(db) as unknown as (
		work: (tx: unknown) => Promise<unknown>,
	) => Promise<unknown>;
	const watched = new Proxy(db, {
		get(target, key) {
			if (key !== "transaction") return Reflect.get(target, key, target);
			return (work: (tx: unknown) => Promise<unknown>) => {
				sent.push("begin");
				return around === undefined ? begin(work) : around(begin, work);
			};
		},
	});
	const provider = drizzleProvider({
		db: watched as unknown as DrizzleDatabase,
		tables: { Note: table(name) },
		...options,
	});
	const over = (tx: IRepositoryProvider) =>
		repositoryOf({
			entity: Note,
			provider: tx,
			actions: ["create", "findMany", "count"],
		});
	const titles = async () =>
		(await over(provider).findMany()).map(({ title }) => title).sort();
	const transaction = <Result>(
		run: (
			notes: ReturnType<typeof over>,
			tx: IRepositoryProvider,
		) => Promise<Result>,
	) =>
		(provider.transaction as NonNullable<typeof provider.transaction>)((tx) =>
			run(over(tx), tx),
		);
	sent.length = 0;
	return { provider, over, titles, transaction };
}

const nested = <Result>(
	tx: IRepositoryProvider,
	run: (provider: IRepositoryProvider) => Promise<Result>,
) => (tx.transaction as NonNullable<typeof tx.transaction>)(run);

/** What `work` rejects with, or "hung" when it does not settle. */
const outcomeOf = (work: Promise<unknown>) =>
	Promise.race([
		work.then(
			(value) => ({ value }),
			(error: unknown) => ({ error }),
		),
		sleep(2000).then(() => "hung"),
	]);

const connectionError = () =>
	Object.assign(new Error("Connection closed"), { code: "CONNECTION_CLOSED" });

describe("the option transactions", () => {
	it('"eager" begins before anything runs (#604)', async () => {
		const { transaction, titles } = await setup({ transactions: "eager" });
		await transaction(async (notes) => {
			expect(sent).toEqual(["begin"]);
			await notes.create({ title: "a" });
		});
		expect(await titles()).toEqual(["a"]);
		await transaction(async () => {});
		expect(sent.filter((each) => each === "begin")).toHaveLength(2);
	});
});

describe("a transaction begins at its first operation", () => {
	it("a command that runs no query sends no BEGIN (#604)", async () => {
		const { provider, over } = await setup();
		class Quote extends useCaseOf({
			name: "Quote",
			blueprint: blueprintOf((ctx) => ({ fail: ctx.boolean })),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			dependencies: { notes: over(provider) },
		}) {
			override async execute() {
				await sleep(1);
				if (this.input.fail) throw new Error("refused");
				return { ok: true };
			}
		}
		const Quotes = commandOf({
			name: "Quotes",
			transaction: true,
			useCases: { quote: Quote },
		});
		expect(await Quotes.run("quote", { fail: false })).toEqual({ ok: true });
		await expect(Quotes.run("quote", { fail: true })).rejects.toThrow(
			"refused",
		);
		expect(sent).toEqual([]);
	});

	it("begins once, before the first query, and commits (#604)", async () => {
		const { transaction, titles } = await setup();
		const value = await transaction(async (notes) => {
			expect(sent).toEqual([]);
			await Promise.all([
				notes.create({ title: "a" }),
				notes.create({ title: "b" }),
			]);
			return notes.count();
		});
		expect(value).toBe(2);
		expect(sent[0]).toBe("begin");
		expect(sent.filter((each) => each === "begin")).toHaveLength(1);
		expect(await titles()).toEqual(["a", "b"]);
	});

	it("rolls back with the error of the work (#604)", async () => {
		const { transaction, titles } = await setup();
		const own = new Error("own");
		expect(
			await outcomeOf(
				transaction(async (notes) => {
					await notes.create({ title: "a" });
					throw own;
				}),
			),
		).toEqual({ error: own });
		expect(await titles()).toEqual([]);
	});

	it("a savepoint opened before any query begins with its first one (#604)", async () => {
		const { transaction, titles, over } = await setup();
		await transaction(async (notes, tx) => {
			await nested(tx, async () => {
				await nested(tx, async () => {});
			});
			expect(sent).toEqual([]);
			await expect(
				nested(tx, async (inner) => {
					await over(inner).create({ title: "undone" });
					expect(sent.slice(0, 2)).toEqual(["begin", "savepoint sp1"]);
					throw new Error("inner");
				}),
			).rejects.toThrow("inner");
			await nested(tx, (inner) =>
				nested(inner, (deep) => over(deep).create({ title: "deep" })),
			);
			await notes.create({ title: "outer" });
		});
		expect(await titles()).toEqual(["deep", "outer"]);
		expect(sent.filter((each) => each === "begin")).toHaveLength(1);
	});

	it("a query nobody waited for ends within the transaction (#604)", async () => {
		const { transaction, titles } = await setup();
		let left: Promise<unknown> = Promise.resolve();
		await transaction(async (notes) => {
			left = notes.create({ title: "left" });
		});
		await left;
		expect(await titles()).toEqual(["left"]);

		await expect(
			transaction(async (notes) => {
				left = notes.create({ title: "undone" });
				throw new Error("stop");
			}),
		).rejects.toThrow("stop");
		await left;
		expect(await titles()).toEqual(["left"]);
	});

	it("a query sent after the end is refused and begins nothing (#604)", async () => {
		const { transaction, titles, over } = await setup();
		const [notes, tx, inner] = await transaction(async (notes, tx) => {
			const inner = await nested(tx, async (provider) => provider);
			return [notes, tx, inner] as const;
		});
		await expect(notes.create({ title: "late" })).rejects.toThrow(
			InvalidRepositoryDeclaration,
		);
		await expect(over(inner).count()).rejects.toThrow("has ended");
		await expect(nested(tx, async () => 1)).rejects.toThrow("has ended");
		expect(sent).toEqual([]);
		expect(await titles()).toEqual([]);
	});

	it("a nested transaction left open past the end begins nothing (#604)", async () => {
		const { transaction, over } = await setup();
		const go = Promise.withResolvers<void>();
		let left: Promise<unknown> = Promise.resolve();
		await transaction(async (_, tx) => {
			left = nested(tx, async (inner) => {
				await go.promise;
				await over(inner).create({ title: "late" });
			});
		});
		go.resolve();
		await expect(left).rejects.toThrow("has ended");
		expect(sent).toEqual([]);
	});

	for (const transactions of ["lazy", "eager"] as const) {
		it(`a nested transaction still open at the end rolls back before the commit, with ${transactions} (#604)`, async () => {
			const { transaction, over, titles } = await setup({ transactions });
			const wrote = Promise.withResolvers<void>();
			const go = Promise.withResolvers<void>();
			let left: Promise<unknown> = Promise.resolve();
			let closed = false;
			await transaction(async (notes, tx) => {
				await notes.create({ title: "kept" });
				left = nested(tx, (inner) =>
					nested(inner, async (innermost) => {
						await over(innermost).create({ title: "left" });
						wrote.resolve();
						await go.promise;
						await over(innermost).create({ title: "late" });
					}),
				).catch((error: unknown) => {
					closed = true;
					return error;
				});
				await wrote.promise;
			});
			// Its work still waits, and it is over already.
			expect(closed).toBe(true);
			const error = await left;
			expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
			expect(String((error as Error).message)).toContain("has ended");
			const before = sent.length;
			go.resolve();
			await sleep(10);
			expect(sent.length).toBe(before);
			expect(await titles()).toEqual(["kept"]);
		});

		it(`one still open when the work around it fails rolls back too, with ${transactions} (#604)`, async () => {
			const { transaction, over, titles } = await setup({ transactions });
			const wrote = Promise.withResolvers<void>();
			let left: Promise<unknown> = Promise.resolve();
			const failure = new Error("The work failed.");
			await expect(
				transaction(async (_, tx) => {
					left = nested(tx, async (inner) => {
						await over(inner).create({ title: "left" });
						wrote.resolve();
						await new Promise(() => {});
					}).catch((error: unknown) => error);
					await wrote.promise;
					throw failure;
				}),
			).rejects.toBe(failure);
			expect(await left).toBeInstanceOf(InvalidRepositoryDeclaration);
			expect(await titles()).toEqual([]);
		});
	}

	it("refuses another value of the option (#604)", () => {
		expect(() =>
			drizzleProvider({
				db: drizzle(client),
				tables: {},
				transactions: "later" as never,
			}),
		).toThrow('Expected transactions to be "lazy" or "eager".');
	});

	it("a synchronous SQLite driver begins at once, as before (#604)", async () => {
		const statements: string[] = [];
		const provider = drizzleProvider({
			db: drizzleSqlite(new Database(":memory:"), {
				logger: { logQuery: (query) => statements.push(query) },
			}),
			tables: {},
		});
		await provider.transaction?.(async () => {
			expect(statements).toEqual(["BEGIN"]);
		});
		expect(statements).toEqual(["BEGIN", "COMMIT"]);
	});
});

describe("a connection that fails", () => {
	it("before the first query rejects the call, also when the work goes on (#604)", async () => {
		const { transaction } = await setup({}, async () => {
			throw connectionError();
		});
		const failed = { error: { message: "Connection closed" } };
		expect(
			await outcomeOf(transaction((notes) => notes.create({ title: "a" }))),
		).toMatchObject(failed);
		// The work swallowed the failure: what it meant to write is not stored.
		expect(
			await outcomeOf(
				transaction(async (notes) => {
					await notes.create({ title: "a" }).catch(() => {});
					await notes.create({ title: "b" }).catch(() => {});
					return "done";
				}),
			),
		).toMatchObject(failed);
		// The second query does not try to begin again.
		expect(sent).toEqual(["begin", "begin"]);
		expect(
			await outcomeOf(
				transaction(async (_, tx) => {
					await nested(tx, (inner) =>
						inner.count({ name: "Note", entity: Note } as never),
					).catch(() => {});
				}),
			),
		).toMatchObject(failed);
	});

	it("after the first query rejects the call at once, and refuses the next queries (#604)", async () => {
		const cut = Promise.withResolvers<never>();
		const { transaction, titles } = await setup({}, (begin, work) =>
			begin((tx) => Promise.race([work(tx), cut.promise])),
		);
		let later: unknown;
		const ended = Promise.withResolvers<void>();
		const outcome = await outcomeOf(
			transaction(async (notes) => {
				await notes.create({ title: "a" });
				cut.reject(connectionError());
				await sleep(20);
				later = await notes.count().catch((error: Error) => error.message);
				ended.resolve();
				throw new Error("the work, once nobody waits for it");
			}),
		);
		expect(outcome).toMatchObject({ error: { message: "Connection closed" } });
		expect(later).toBeUndefined();
		await ended.promise;
		expect(later).toBe("Connection closed");
		expect(await titles()).toEqual([]);
	});

	it("while a savepoint is open sends nothing more over it (#604)", async () => {
		const cut = Promise.withResolvers<never>();
		const { transaction, over } = await setup({}, (begin, work) =>
			begin((tx) => Promise.race([work(tx), cut.promise])),
		);
		const ended = Promise.withResolvers<unknown>();
		const outcome = await outcomeOf(
			transaction(async (_, tx) => {
				await nested(tx, async (inner) => {
					await over(inner).create({ title: "a" });
					cut.reject(connectionError());
					await sleep(10);
					sent.length = 0;
				}).catch(ended.resolve);
			}),
		);
		expect(outcome).toMatchObject({ error: { message: "Connection closed" } });
		expect(await ended.promise).toMatchObject({ message: "Connection closed" });
		await sleep(10);
		expect(sent).toEqual([]);
	});

	it("a commit that fails rejects the call (#604)", async () => {
		const { transaction } = await setup({}, async (begin, work) => {
			await begin(work);
			throw connectionError();
		});
		expect(
			await outcomeOf(transaction((notes) => notes.create({ title: "a" }))),
		).toMatchObject({ error: { message: "Connection closed" } });
	});
});
