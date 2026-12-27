import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { type RepositoryContext, schemaLockOf } from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as pglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

/*
 * Full-text search (#662): the same cases in memory, on SQLite and on PGlite,
 * and on a Postgres server when `AFORA_POSTGRES_URL` names one.
 */

setDefaultTimeout(60_000);

class Post extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		title: ctx.string,
		body: ctx.optional.string,
		votes: ctx.optional.integer,
		secret: ctx.optional.string,
	})),
	{
		name: "Post",
		sensitive: ["secret"],
		change: ["title", "body", "votes"],
		expires: { after: { days: 400 } },
	},
) {}

const search = ["title", "body"] as const;
const indexes = { words: { where: [], search } } as const;

type Row = Record<string, unknown>;
interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: DrizzleProviderOptions["db"];
	run(statement: string): Promise<void>;
	all(query: string, params?: unknown[]): Promise<Row[]>;
	readonly sent: { query: string; params: unknown[] }[];
}

const closing: (() => Promise<unknown>)[] = [];
afterAll(async () => {
	for (const close of closing) await close();
});
const logged = () => {
	const sent: Store["sent"] = [];
	return {
		sent,
		logger: {
			logQuery: (query: string, params: unknown[]) =>
				void sent.push({ query, params }),
		},
	};
};

const stores: Record<string, () => Promise<Store>> = {
	sqlite: async () => {
		const db = new Database(":memory:");
		const { sent, logger } = logged();
		return {
			dialect: "sqlite",
			db: sqlite(db, { logger }),
			run: async (statement) => void db.run(statement),
			all: async (query, params = []) =>
				db.query(query).all(...(params as string[])) as Row[],
			sent,
		};
	},
	pglite: async () => {
		const client = new PGlite();
		closing.push(() => client.close());
		const { sent, logger } = logged();
		return {
			dialect: "postgres",
			db: pglite(client, { logger }),
			run: async (statement) => void (await client.exec(statement)),
			all: async (query, params = []) =>
				(await client.query<Row>(query, params)).rows,
			sent,
		};
	},
};
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	const schema = `afora_search_test_${process.pid}`;
	const pool = new SQL(url, {
		max: 4,
		connection: { search_path: schema },
	} as never);
	closing.push(async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.close();
	});
	stores["a Postgres server"] = async () => {
		await pool.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await pool.unsafe(`CREATE SCHEMA ${schema}`);
		const { sent, logger } = logged();
		return {
			dialect: "postgres",
			db: server({ client: pool, logger }),
			run: async (statement) => void (await pool.unsafe(statement)),
			all: async (query, params = []) =>
				[...(await pool.unsafe(query, params))] as Row[],
			sent,
		};
	};
}

const APPLY = { migrations: "apply", createTables: true } as const;
const providerOn = (
	store: Store,
	given: object = { indexes },
	options: object = APPLY,
) =>
	drizzleProvider({
		db: store.db,
		tables: {
			Post: drizzleTableOf(Post, { dialect: store.dialect, ...given } as never),
		},
		...options,
	});

const appOf = (provider: object, options: object = { indexes }) => {
	const Posts = repositoryOf({
		entity: Post,
		provider: provider as ReturnType<typeof drizzleProvider>,
		deletion: "soft",
		actions: [
			"search",
			"create",
			"update",
			"patch",
			"patchMany",
			"incrementMany",
			"deleteMany",
			"delete",
			"restore",
			"increment",
			"findById",
		],
		...(options as { indexes: typeof indexes }),
	});
	return applicationOf({
		name: "blog",
		entities: { Post },
		repositories: { Posts },
	});
};

const contextOf = (more: object = {}) =>
	({
		entity: Post,
		name: "PostRepository",
		unique: ["id"],
		indexes,
		expiry: { key: "expiresAt" },
		env: {},
		...more,
	}) as unknown as RepositoryContext;
const asked = (...words: string[]) => ({
	index: "words",
	search: { keys: search, words },
});
const at = { createdAt: "2027-01-01T00:00:00.000Z", tenant: "t" };

for (const name of ["memory", ...Object.keys(stores)]) {
	describe(`search on ${name}`, () => {
		const ready = async () => {
			const store = await stores[name]?.();
			const provider =
				store === undefined ? inMemoryProvider() : providerOn(store);
			const app = appOf(provider);
			await app.migrate({ mode: "apply" });
			const { Posts } = app.repositories;
			const titles = async (text: string, query: object = {}) =>
				(await Posts.search(text, query)).items.map(({ title }) => title);
			return { store, provider, Posts, titles };
		};

		it("finds what holds every word in any key, best first, by page (#662)", async () => {
			const { Posts, titles } = await ready();
			await Posts.create({
				...{ tenant: "t", votes: 1 },
				title: "Longe",
				body: `um pão ${"e outra coisa ".repeat(20)}`,
			});
			await Posts.create({ tenant: "t", votes: 2, title: "PÃO", body: "pao" });
			await Posts.create({ tenant: "t", votes: 3, title: "Bolo" });
			expect(await titles("pão")).toEqual(["PÃO", "Longe"]);
			expect(await titles("pao", { limit: 1, offset: 1 })).toEqual(["Longe"]);
			expect(await titles("pao", { where: { votes: { gt: 1 } } })).toEqual([
				"PÃO",
			]);
			expect(await titles("longe coisa")).toEqual(["Longe"]);
			expect(await titles("bolo pao")).toEqual([]);
			expect((await Posts.search("pao", { limit: 1 })).total).toBe(2);
			const { excerpts } = await Posts.search("bolo", { excerpts: true });
			expect(excerpts).toMatchObject([
				{ key: "title", text: "Bolo", marks: [{ start: 0, end: 4 }] },
			]);
		});

		it("rows that answer as well come in the order of their ids, on every page (#662)", async () => {
			const { Posts } = await ready();
			const ids: unknown[] = [];
			for (let i = 0; i < 7; i++)
				ids.push((await Posts.create({ tenant: "t", title: "igual" })).id);
			const read: unknown[] = [];
			for (let offset = 0; offset < 7; offset += 2)
				for (const { id } of (await Posts.search("igual", { limit: 2, offset }))
					.items)
					read.push(id);
			expect(read).toEqual([...ids].sort());
		});

		it("every write keeps it: create, update, patch, the writes of many, deletion and its undoing (#662)", async () => {
			const { Posts, titles, provider } = await ready();
			const { id } = await Posts.create({ tenant: "t", title: "um" });
			const post = (await Posts.findById(id)) as Post;
			post.change.title("dois");
			await Posts.update(post);
			expect([await titles("um"), await titles("dois")]).toEqual([
				[],
				["dois"],
			]);
			await Posts.patch(id, { title: "tres", body: "corpo" });
			expect([await titles("dois"), await titles("tres corpo")]).toEqual([
				[],
				["tres"],
			]);
			await Posts.patchMany({
				where: { tenant: "t" },
				set: { title: "quatro" },
				limit: 10,
			} as never);
			expect([await titles("tres"), await titles("quatro")]).toEqual([
				[],
				["quatro"],
			]);
			await Posts.increment(id, { votes: 1 } as never);
			await Posts.incrementMany({
				where: { tenant: "t" },
				by: { votes: 1 },
				limit: 10,
			} as never);
			expect(await titles("quatro")).toEqual(["quatro"]);
			await Posts.delete(id);
			expect(await titles("quatro")).toEqual([]);
			expect(await titles("quatro", { withDeleted: true })).toEqual(["quatro"]);
			await Posts.restore(id);
			expect(await titles("quatro")).toEqual(["quatro"]);

			// The upsert of an increment, on a row that is not there, is, and expired.
			const context = contextOf();
			const upsert = (title: string, now: string, set?: Row) =>
				provider.increment?.(context, "b", { votes: 1 }, {
					create: { ...at, title, expiresAt: "2027-02-01T00:00:00.000Z" },
					...(set && { set }),
					now,
				} as never);
			const count = (word: string) =>
				provider.count(context, { ...asked(word), withExpired: true });
			await upsert("cinco", "2027-01-02T00:00:00.000Z");
			expect(await count("cinco")).toBe(1);
			await upsert("nada", "2027-01-02T00:00:00.000Z", { title: "seis" });
			expect([await count("cinco"), await count("seis")]).toEqual([0, 1]);
			await upsert("sete", "2027-03-01T00:00:00.000Z");
			expect([await count("seis"), await count("sete")]).toEqual([0, 1]);
			await provider.remove(context, "b");
			expect(await count("sete")).toBe(0);
		});

		it("a change rolled back leaves the index as it was (#662)", async () => {
			const { Posts, titles, provider, store } = await ready();
			const { id } = await Posts.create({ tenant: "t", title: "antes" });
			const context = contextOf();
			const undone = provider.transaction?.(async (tx) => {
				await tx.insert(context, { ...at, id: "x", title: "fantasma" });
				await tx.patch?.(context, id, { title: "depois" }, {} as never);
				// It would be found, had the transaction been kept.
				expect(await tx.count(context, asked("fantasma"))).toBe(1);
				expect(await tx.count(context, asked("depois"))).toBe(1);
				throw new Error("undone");
			});
			await expect(undone as Promise<unknown>).rejects.toThrow("undone");
			expect(await titles("fantasma")).toEqual([]);
			expect(await titles("depois")).toEqual([]);
			expect(await titles("antes")).toEqual(["antes"]);
			if (store?.dialect === "sqlite") {
				const [table] = await store.all(
					"SELECT name FROM sqlite_master WHERE sql LIKE '%USING fts5%'",
				);
				const [rows] = await store.all(
					`SELECT count(*) AS total FROM "${table?.name}"`,
				);
				expect(rows?.total).toBe(1);
			}
		});

		it("a use case that fails after a write leaves nothing to find (#662)", async () => {
			const { provider, titles } = await ready();
			const Posts = repositoryOf({
				entity: Post,
				provider: provider as ReturnType<typeof drizzleProvider>,
				actions: ["create", "search"],
				indexes,
			});
			let found = 0;
			const fail = (page: { readonly total: number }): number => {
				found = page.total;
				throw new Error("late");
			};
			const Fail = useCaseOf({
				name: "Fail",
				blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
				response: blueprintOf((ctx) => ({ total: ctx.integer })),
				dependencies: { posts: Posts },
				steps: [
					{
						create: "posts",
						value: { tenant: "t", title: "$input.title" },
						as: "post",
					},
					{ find: "posts.search", args: ["$input.title"], as: "page" },
					{ run: "fail", fn: fail, args: ["$page"], as: "total" },
					{ return: { total: "$total" } },
				],
			});
			const Desk = commandOf({
				name: "Desk",
				transaction: true,
				useCases: { fail: Fail },
			});
			await expect(Desk.run("fail", { title: "tarde" })).rejects.toThrow(
				"late",
			);
			expect(found).toBe(1);
			expect(await titles("tarde")).toEqual([]);
		});

		it("a row of another tenant, a deleted or expired one and a sensitive value never reach a result (#662)", async () => {
			const { provider } = await ready();
			const context = contextOf();
			const rows = [
				{ id: "a", title: "agulha" },
				{ id: "b", title: "agulha", tenant: "outro" },
				{ id: "c", title: "agulha", deletedAt: "2027-01-01T00:00:00.000Z" },
				{ id: "d", title: "agulha", expiresAt: "2027-01-02T00:00:00.000Z" },
				{ id: "e", title: "palheiro", secret: "agulha" },
			];
			for (const row of rows) await provider.insert(context, { ...at, ...row });
			const now = "2027-01-03T00:00:00.000Z";
			const ids = async (query: object) =>
				(
					await provider.findMany(context, {
						...asked("agulha"),
						now,
						...query,
					})
				)
					.map(({ id }) => id)
					.sort();
			const mine = { where: { tenant: "t" } };
			expect(await ids(mine)).toEqual(["a"]);
			expect(
				await provider.count(context, { ...asked("agulha"), now, ...mine }),
			).toBe(1);
			// Each is there, and only what leaves it out does.
			expect(await ids({})).toEqual(["a", "b"]);
			expect(await ids({ ...mine, withDeleted: true })).toEqual(["a", "c"]);
			expect(await ids({ ...mine, withExpired: true })).toEqual(["a", "d"]);
		});

		it("the order says nothing of the rows left out: those of another tenant, deleted or expired (#662)", async () => {
			const { provider } = await ready();
			const context = contextOf();
			const add = (id: string, title: string, more: object = {}) =>
				provider.insert(context, { ...at, id, title, ...more });
			await add("a1", "merger merger qzxv");
			await add("a2", "merger qzxv qzxv");
			await add("a3", "qzxv");
			for (let i = 0; i < 30; i++) await add(`f${i}`, `filler ${i}`);
			const now = "2027-01-03T00:00:00.000Z";
			const order = async () =>
				(
					await provider.findMany(context, {
						...asked("merger", "qzxv"),
						where: { tenant: "t" },
						now,
					})
				).map(({ id }) => id);
			// As good as each other, so they come by id.
			expect(await order()).toEqual(["a1", "a2"]);
			for (let i = 0; i < 4; i++) {
				await add(`b${i}`, "merger", { tenant: "outro" });
				await add(`c${i}`, "merger", { deletedAt: at.createdAt });
				await add(`d${i}`, "merger", { expiresAt: at.createdAt });
				expect(await order()).toEqual(["a1", "a2"]);
			}
			for (let i = 0; i < 9; i++)
				await add(`e${i}`, "qzxv", { tenant: "outro" });
			expect(await order()).toEqual(["a1", "a2"]);
		});

		it("a word counts each time a text holds it, side by side too (#662)", async () => {
			const { Posts, titles } = await ready();
			for (const title of ["eco x eco y", "eco eco eco z", "eco w x y"])
				await Posts.create({ tenant: "t", title });
			expect(await titles("eco")).toEqual([
				"eco eco eco z",
				"eco x eco y",
				"eco w x y",
			]);
		});

		it("no text is syntax of the engine, and none fails (#662)", async () => {
			const { Posts, titles } = await ready();
			await Posts.create({ tenant: "t", title: "gato e cão NEAR 1e5 não" });
			for (const text of [
				'"',
				"'",
				"gato*",
				"title:gato",
				"gato AND",
				"NOT gato",
				"(gato",
				"^gato",
				"gato:*",
				"!gato",
				"gato & | cao",
				"<->",
				"\\",
				"%",
				"\0",
				"\ud800",
				"\u0301",
				"$1 ?",
				"-- ; DROP TABLE post",
				"é".repeat(200),
				"a b ".repeat(50),
			])
				expect(Array.isArray(await titles(text))).toBe(true);
			expect(await titles("gato*")).toHaveLength(1);
			expect(await titles("NEAR(gato, 1E5)")).toHaveLength(1);
			expect(await titles("gato AND cao")).toEqual([]);
			expect(await titles("não")).toHaveLength(1);
		});

		it("words of any alphabet are found, and a text of any length is kept (#662)", async () => {
			const { Posts, titles } = await ready();
			for (const title of [
				"ΟΔΟΣ",
				"がく",
				"हिन्दी भाषा",
				"Straße",
				"한글",
				"Ёлка",
			]) {
				await Posts.create({ tenant: "t", title });
				expect([title, await titles(title)]).toEqual([title, [title]]);
			}
			const astral = Array.from({ length: 70_000 }, (_, i) =>
				String.fromCodePoint(0x20000 + (i % 42_000)),
			).join(" ");
			const long = `${"palavra".repeat(500)} fim`;
			await Posts.create({ tenant: "t", title: "astral", body: astral });
			await Posts.create({ tenant: "t", title: long, body: "x ".repeat(3e5) });
			expect(await titles("astral")).toEqual(["astral"]);
			expect(await titles("fim")).toHaveLength(1);
		});
	});
}

for (const [name, open] of Object.entries(stores)) {
	describe(`the index of a search on ${name}`, () => {
		it("serves the search, and no read gives what it keeps (#662)", async () => {
			const store = await open();
			const provider = providerOn(store);
			const { Posts } = await (async () => {
				const app = appOf(provider);
				await app.migrate({ mode: "apply" });
				return app.repositories;
			})();
			for (let i = 0; i < 300; i++)
				await Posts.create({ tenant: "t", title: `post ${i}` });
			store.sent.length = 0;
			const { items } = await Posts.search("217");
			expect(items).toHaveLength(1);
			expect(JSON.stringify(items)).not.toContain("_words");
			const read = store.sent.find(({ query }) => query.includes("order by"));
			if (store.dialect === "sqlite") {
				const plan = await store.all(
					`EXPLAIN QUERY PLAN ${read?.query}`,
					read?.params,
				);
				const text = JSON.stringify(plan);
				expect(text).toContain("VIRTUAL TABLE INDEX");
				expect(text).not.toMatch(/SCAN post"/);
				return;
			}
			await store.run("ANALYZE post");
			const plan = JSON.stringify(
				await store.all(`EXPLAIN (COSTS OFF) ${read?.query}`, read?.params),
			);
			expect(plan).toContain("Bitmap Index Scan on post_search_");
			expect(plan).not.toContain("Seq Scan");
		});

		it("rows stored before it are refused until app.migrate fills them (#662)", async () => {
			const store = await open();
			const before = applicationOf({
				name: "blog",
				entities: { Post },
				repositories: {
					Posts: repositoryOf({
						entity: Post,
						provider: providerOn(store, {}),
						actions: ["create"],
					}),
				},
			});
			await before.migrate({ mode: "apply" });
			await before.repositories.Posts.create({ tenant: "t", title: "velho" });
			const app = appOf(providerOn(store));
			const { Posts } = app.repositories;
			await expect(Posts.search("velho")).rejects.toThrow();
			const report = await app.migrate({ mode: "apply" });
			expect(JSON.stringify(report)).toContain('"textFilled":1');
			expect((await Posts.search("velho")).total).toBe(1);
			// Nothing is left to do.
			expect(JSON.stringify(await app.migrate({ mode: "apply" }))).toContain(
				'"textFilled":0',
			);

			// A row written around the provider is said, not missed.
			await store.run(
				`UPDATE post SET title_words = NULL WHERE title = 'velho'`,
			);
			const other = appOf(providerOn(store)).repositories.Posts;
			const refused = await other.search("velho").catch((error) => error);
			expect(refused).toBeInstanceOf(InvalidRepositoryQuery);
			expect(refused.details.reason).toContain("app.migrate");
		});

		it("other keys make another index in its place (#662)", async () => {
			const store = await open();
			const names = async () =>
				(
					await store.all(
						store.dialect === "sqlite"
							? "SELECT name FROM sqlite_master WHERE name LIKE 'post_search%'"
							: "SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE 'post_search%'",
					)
				)
					.map((row) => String(row.name))
					.sort();
			const first = appOf(providerOn(store));
			await first.migrate({ mode: "apply" });
			await first.repositories.Posts.create({
				tenant: "t",
				title: "capa",
				body: "miolo",
			});
			const [old] = await names();
			const fewer = {
				indexes: { words: { where: [], search: ["title"] } },
			};
			const second = appOf(providerOn(store, fewer), fewer);
			await second.migrate({ mode: "apply" });
			const { Posts } = second.repositories;
			expect((await Posts.search("capa")).total).toBe(1);
			expect((await Posts.search("miolo")).total).toBe(0);
			const now = await names();
			expect(now.length).toBeGreaterThan(0);
			expect(now.some((each) => each.startsWith(old as string))).toBe(false);
			await second.migrate({ mode: "apply" });
			expect(await names()).toEqual(now);
		});

		it("a searched key that gets another name is searched by it (#662)", async () => {
			const store = await open();
			const appWith = (entity: typeof Post, key: string) => {
				const given = { words: { where: [], search: [key] } } as never;
				const provider = drizzleProvider({
					db: store.db,
					tables: {
						Note: drizzleTableOf(entity, {
							dialect: store.dialect,
							indexes: given,
						}),
					},
					...APPLY,
				});
				const Notes = repositoryOf({
					entity,
					provider,
					actions: ["create", "search"],
					indexes: given,
				} as never) as unknown as {
					create(input: object): Promise<unknown>;
					search(text: string): Promise<{ total: number }>;
				};
				const app = applicationOf({
					name: "notes",
					entities: { Note: entity },
					repositories: { Notes: Notes as never },
				});
				return { app, Notes };
			};
			class Old extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Note" },
			) {}
			class New extends entityOf(
				blueprintOf((ctx) => ({
					heading: ctx.string.with({ renamedFrom: "title" }),
				})),
				{ name: "Note" },
			) {}
			const old = appWith(Old as never, "title");
			await old.app.migrate({ mode: "apply" });
			await old.Notes.create({ title: "Pão" });
			const now = appWith(New as never, "heading");
			await now.app.migrate({
				mode: "apply",
				lock: schemaLockOf(old.app.describe()),
				destructive: true,
			});
			await now.Notes.create({ heading: "outro pao" });
			expect((await now.Notes.search("pao")).total).toBe(2);
		});

		/** What the database has of a search and of its words. */
		const leftIn = async (store: Store) =>
			(
				await store.all(
					store.dialect === "sqlite"
						? "SELECT name FROM sqlite_master WHERE name LIKE '%search%' OR name LIKE '%_pending'"
						: "SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE '%search%' OR indexname LIKE '%_pending'",
				)
			).map(({ name }) => name);

		it("a searched key can be removed, and its words go with it (#662)", async () => {
			const store = await open();
			const body = ["title", "body"];
			const appWith = (entity: typeof Post, keys: readonly string[]) => {
				const options = {
					indexes: {
						words: { where: [], search: keys },
						...(keys.length > 1 && {
							starts: { where: [], startsWith: "body" },
						}),
					},
					...(keys.length > 1 && { text: ["body"] }),
				} as never as { indexes: typeof indexes };
				const Notes = repositoryOf({
					entity,
					provider: drizzleProvider({
						db: store.db,
						tables: {
							Note: drizzleTableOf(entity, {
								dialect: store.dialect,
								...options,
							} as never),
						},
						...APPLY,
					}),
					actions: ["create", "search"],
					...options,
				});
				return applicationOf({
					name: "notes",
					entities: { Note: entity },
					repositories: { Notes },
				});
			};
			class Old extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string, body: ctx.string })),
				{ name: "Note" },
			) {}
			class New extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Note" },
			) {}
			const old = appWith(Old as never, body);
			await old.migrate({ mode: "apply" });
			await old.repositories.Notes.create({ title: "ab", body: "cd" } as never);
			const now = appWith(New as never, ["title"]);
			await now.migrate({
				mode: "apply",
				lock: schemaLockOf(old.describe()),
				destructive: true,
			});
			expect((await now.repositories.Notes.search("ab")).total).toBe(1);
			expect((await now.repositories.Notes.search("cd")).total).toBe(0);
			const [row] = await store.all("SELECT * FROM note");
			expect(Object.keys(row as Row).filter((key) => /body/.test(key))).toEqual(
				[],
			);
			expect(
				(await leftIn(store)).filter((name) => /body/.test(String(name))),
			).toEqual([]);
			await now.repositories.Notes.create({ title: "ef" } as never);
			expect((await now.repositories.Notes.search("ef")).total).toBe(1);
		});

		it("a search that is no longer declared leaves nothing to write, and one that comes back is refused until app.migrate (#662)", async () => {
			const store = await open();
			const first = appOf(providerOn(store));
			await first.migrate({ mode: "apply" });
			const { id } = await first.repositories.Posts.create({
				tenant: "t",
				title: "velho",
			});
			const without = applicationOf({
				name: "blog",
				entities: { Post },
				repositories: {
					Posts: repositoryOf({
						entity: Post,
						provider: providerOn(store, {}),
						actions: ["patch"],
					}),
				},
			});
			await without.migrate({ mode: "apply" });
			expect(await leftIn(store)).toEqual([]);
			await without.repositories.Posts.patch(id, { title: "novo" });
			const back = appOf(providerOn(store));
			const { Posts } = back.repositories;
			const refused = await Posts.search("velho").catch((error) => error);
			expect(refused).toBeInstanceOf(InvalidRepositoryQuery);
			expect(refused.details.reason).toContain("app.migrate");
			await back.migrate({ mode: "apply" });
			expect((await Posts.search("velho")).total).toBe(0);
			expect((await Posts.search("novo")).total).toBe(1);
		});

		it("a table dropped by hand is made again with its search (#662)", async () => {
			const store = await open();
			await appOf(providerOn(store)).migrate({ mode: "apply" });
			await store.run("DROP TABLE post");
			const app = appOf(providerOn(store));
			await app.migrate({ mode: "apply" });
			await app.repositories.Posts.create({ tenant: "t", title: "de novo" });
			expect((await app.repositories.Posts.search("novo")).total).toBe(1);
		});

		it("two tables with long names that start the same have a search each (#662)", async () => {
			const store = await open();
			const names = ["x", "y"].map((end) => `${"a".repeat(50)}${end}`);
			for (const [at, long] of names.entries()) {
				const app = appOf(providerOn(store, { indexes, name: long }));
				await app.migrate({ mode: "apply" });
				await app.repositories.Posts.create({
					tenant: "t",
					title: `texto ${at}`,
				});
				expect((await app.repositories.Posts.search("texto")).total).toBe(1);
				const again = await app.migrate({ mode: "apply" });
				expect(JSON.stringify(again)).toContain('"textFilled":0');
			}
		});

		it("a file of migrations makes the same search (#662)", async () => {
			const store = await open();
			const folder = await mkdtemp(join(tmpdir(), "q-search-"));
			const file = join(folder, "0001.sql");
			const app = appOf(
				providerOn(store, undefined, {
					migrations: { file },
					createTables: true,
				}),
			);
			await app.migrate({ mode: "apply" });
			const text = await readFile(file, "utf8");
			await rm(folder, { recursive: true });
			for (const statement of text.split("--> statement-breakpoint"))
				await store.run(statement);
			await app.repositories.Posts.create({ tenant: "t", title: "pronto" });
			expect((await app.repositories.Posts.search("pronto")).total).toBe(1);
		});

		it("a table that keeps no words of the keys refuses the search (#662)", async () => {
			const store = await open();
			const app = appOf(providerOn(store, {}));
			await app.migrate({ mode: "apply" });
			const refused = await app.repositories.Posts.search("a").catch(
				(error) => error,
			);
			expect(refused).toBeInstanceOf(InvalidRepositoryQuery);
			expect(refused.details.reason).toContain("drizzleTableOf");
		});

		it("a language finds a word by its stem on Postgres, and as written elsewhere (#662)", async () => {
			const store = await open();
			const english = {
				indexes: { words: { where: [], search, language: "english" } },
			};
			const app = appOf(providerOn(store, english), english);
			await app.migrate({ mode: "apply" });
			const { Posts } = app.repositories;
			await Posts.create({ tenant: "t", title: "The runners were running" });
			expect((await Posts.search("running")).total).toBe(1);
			expect((await Posts.search("runs")).total).toBe(
				store.dialect === "postgres" ? 1 : 0,
			);
		});
	});
}

it("drizzleTableOf refuses what cannot be searched (#662)", () => {
	const over =
		(index: object, options: object = {}) =>
		() =>
			drizzleTableOf(Post, {
				dialect: "sqlite",
				indexes: { words: { where: [], ...index } } as never,
				...options,
			});
	expect(over({ search: ["secret"] })).toThrow(/sensitive/);
	expect(over({ search: ["votes"] })).toThrow(/not hold a text/);
	expect(over({ search: ["nope"] })).toThrow(/not a key/);
	expect(
		over(
			{ search: ["title"] },
			{ overrides: { body: { name: "title_words" } } },
		),
	).toThrow(/title_words/);
});
