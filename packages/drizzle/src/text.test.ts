import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	repositoryOf,
	sequenceOf,
} from "@afora/core";
import {
	foldText,
	type RepositoryContext,
	schemaLockOf,
} from "@afora/core/adapters";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as server } from "drizzle-orm/bun-sql";
import { drizzle as sqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as pglite } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

/*
 * The folded text of a key (#660): what keeps it, what fills it and what a
 * search does meanwhile. On SQLite and PGlite, and on a Postgres server when
 * `AFORA_POSTGRES_URL` names one.
 */

setDefaultTimeout(60_000);

class Person extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		name: ctx.string,
		nick: ctx.optional.string,
		points: ctx.optional.integer,
		secret: ctx.optional.string,
	})),
	{
		name: "Person",
		sensitive: ["secret"],
		change: ["name", "nick", "points"],
		expires: { after: { days: 400 } },
	},
) {}

/** Before `nick` was a key. */
class PersonV1 extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		name: ctx.string,
		points: ctx.optional.integer,
		secret: ctx.optional.string,
	})),
	{
		name: "Person",
		sensitive: ["secret"],
		change: ["name"],
		expires: { after: { days: 400 } },
	},
) {}

/** `name` under another name, and `nick` with no text kept any more. */
class PersonV2 extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		title: ctx.string.with({ renamedFrom: "name" } as never),
		alias: ctx.optional.string.with({ renamedFrom: "nick" } as never),
		points: ctx.optional.integer,
		secret: ctx.optional.string,
	})),
	{
		name: "Person",
		sensitive: ["secret"],
		change: ["title"],
		expires: { after: { days: 400 } },
	},
) {}

const text = ["name", "nick"] as const;
const indexes = {
	byName: { where: [], startsWith: "name" },
	byTenantName: { where: ["tenant"], startsWith: "name" },
} as const;

type Db = DrizzleProviderOptions["db"];
type Row = Record<string, unknown>;
interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: Db;
	run(statement: string): Promise<void>;
	all(query: string): Promise<Row[]>;
}

const client = new PGlite();
const closing: (() => Promise<unknown>)[] = [() => client.close()];
afterAll(async () => {
	for (const close of closing) await close();
});

const stores: Record<string, () => Promise<Store>> = {
	sqlite: async () => {
		const db = new Database(":memory:");
		return {
			dialect: "sqlite",
			db: sqlite(db),
			run: async (statement) => void db.run(statement),
			all: async (query) => db.query(query).all() as Row[],
		};
	},
	pglite: async () => {
		await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
		return {
			dialect: "postgres",
			db: pglite(client),
			run: async (statement) => void (await client.exec(statement)),
			all: async (query) => (await client.query<Row>(query)).rows,
		};
	},
};
const url = process.env.AFORA_POSTGRES_URL;
if (url !== undefined) {
	const schema = `afora_text_test_${process.pid}`;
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
		return {
			dialect: "postgres",
			db: server({ client: pool }),
			run: async (statement) => void (await pool.unsafe(statement)),
			all: async (query) => [...(await pool.unsafe(query))] as Row[],
		};
	};
}

const tableOf = (dialect: Store["dialect"], options: object = {}) =>
	drizzleTableOf(Person, { dialect, text, indexes, ...options } as never);

const APPLY = { migrations: "apply", createTables: true } as const;
const providerOn = (store: Store, table: unknown, options: object = APPLY) =>
	drizzleProvider({
		db: store.db,
		tables: { Person: table },
		...options,
	});

const appOf = (
	provider: ReturnType<typeof drizzleProvider>,
	options: object = { text, indexes },
	entity: typeof Person = Person,
) =>
	applicationOf({
		name: "people",
		entities: { Person: entity },
		repositories: {
			People: repositoryOf({
				entity,
				provider,
				deletion: "soft",
				actions: [
					"create",
					"update",
					"delete",
					"restore",
					"increment",
					"patch",
					"findMany",
					"findById",
					"count",
					"findCursor",
					"findPage",
				],
				...options,
			}),
		},
	});

/** What the table keeps: each name with its folded text. */
const keptIn = async (store: Store) =>
	(
		await store.all(
			"SELECT name, name_folded, nick, nick_folded FROM person ORDER BY id",
		)
	).map((row) => Object.values(row));

const reasonOf = async (work: Promise<unknown>) => {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	return error as Error & {
		details: { reason: string };
	};
};

for (const [name, open] of Object.entries(stores)) {
	describe(`folded text on ${name}`, () => {
		/** An application over a new table with folded text. */
		const ready = async () => {
			const store = await open();
			const provider = providerOn(store, tableOf(store.dialect));
			const app = appOf(provider);
			await app.migrate({ mode: "apply" });
			return { store, provider, app, People: app.repositories.People };
		};

		it("create, update, patch, delete and restore keep it (#660)", async () => {
			const { store, People } = await ready();
			const { id } = await People.create({
				tenant: "t",
				name: "São",
				nick: "Zé",
			});
			expect(await keptIn(store)).toEqual([["São", "sao", "Zé", "ze"]]);

			const held = (await People.findById(id)) as Person;
			held.change.name("ÉMILE");
			await People.update(held);
			expect(await keptIn(store)).toEqual([["ÉMILE", "emile", "Zé", "ze"]]);

			await People.patch(id, { name: "Łódź" });
			expect(await keptIn(store)).toEqual([["Łódź", "lodz", "Zé", "ze"]]);
			await People.delete(id);
			expect(await People.count({ where: { name: { contains: "LOD" } } })).toBe(
				0,
			);
			await People.restore(id);
			expect(await People.count({ where: { name: { contains: "LOD" } } })).toBe(
				1,
			);
		});

		it("the provider keeps it in insert, update, increment and patch (#660)", async () => {
			const { store, provider } = await ready();
			const context = {
				entity: Person,
				name: "PersonRepository",
				unique: ["id"],
				expiry: { key: "expiresAt" },
				env: {},
			} as unknown as RepositoryContext;
			const at = { createdAt: "2027-01-01T00:00:00.000Z", tenant: "t" };
			const now = "2027-01-02T00:00:00.000Z";
			const later = "2027-02-01T00:00:00.000Z";
			await provider.insert(context, { id: "a", ...at, name: "Á", nick: "Ç" });
			await provider.update(context, { id: "a", ...at, name: "É" });
			expect(await keptIn(store)).toEqual([["É", "e", null, null]]);
			await provider.increment?.(context, "a", { points: 1 }, {
				set: { name: "Ñ", nick: "Ü" },
				now,
			} as never);
			expect(await keptIn(store)).toEqual([["Ñ", "n", "Ü", "u"]]);
			await provider.patch?.(context, "a", { name: "Ö" }, {
				clear: ["nick"],
				now,
			} as never);
			expect(await keptIn(store)).toEqual([["Ö", "o", null, null]]);

			// The upsert of an increment: it inserts, adds, then replaces what expired.
			const upsert = (create: Row, set: Row | undefined, time: string) =>
				provider.increment?.(context, "b", { points: 1 }, {
					create: { ...at, ...create },
					...(set && { set }),
					now: time,
				} as never);
			await upsert(
				{ name: "Ína", nick: "Ô", expiresAt: later },
				undefined,
				now,
			);
			expect((await keptIn(store))[1]).toEqual(["Ína", "ina", "Ô", "o"]);
			await upsert({ name: "não", expiresAt: later }, { nick: "Ã" }, now);
			expect((await keptIn(store))[1]).toEqual(["Ína", "ina", "Ã", "a"]);
			await upsert({ name: "Nova" }, { nick: "Ã" }, "2027-03-01T00:00:00.000Z");
			expect((await keptIn(store))[1]).toEqual(["Nova", "nova", null, null]);

			// Inside a transaction, a numbered insert included.
			await provider.transaction?.(async (tx) => {
				await tx.update(context, { id: "a", ...at, name: "TÊ" });
			});
			expect((await keptIn(store))[0]).toEqual(["TÊ", "te", null, null]);
		});

		it("an entity with a sequence keeps it, and a create in a transaction (#660)", async () => {
			class Ticket extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string, number: sequenceOf() })),
				{ name: "Ticket" },
			) {}
			const store = await open();
			const provider = drizzleProvider({
				db: store.db,
				tables: {
					Ticket: drizzleTableOf(Ticket, {
						dialect: store.dialect,
						text: ["title"],
					}),
					afora_sequences: drizzleSequencesTable(store.dialect),
				},
				...APPLY,
			});
			const Tickets = repositoryOf({
				entity: Ticket,
				provider,
				actions: ["create", "findMany"],
				text: ["title"],
			});
			await applicationOf({
				name: "tickets",
				entities: { Ticket },
				repositories: { Tickets },
			}).migrate({ mode: "apply" });
			await provider.insert(
				{
					entity: Ticket,
					name: "TicketRepository",
					unique: ["id"],
					sequences: { number: {} },
					env: {},
				} as unknown as RepositoryContext,
				{ id: "a", createdAt: "2027-01-01T00:00:00.000Z", title: "Ação" },
			);
			expect(
				await store.all("SELECT title_folded AS kept FROM ticket"),
			).toEqual([{ kept: "acao" }]);
		});

		it("no read gives it: a row, a page, a cursor, what a write returns (#660)", async () => {
			const { People, provider } = await ready();
			const { id } = await People.create({ tenant: "t", name: "São" });
			const where = { name: { startsWith: "sa" } } as const;
			const given = [
				await People.findById(id),
				...(await People.findMany({ where })),
				...(await People.findPage({ where })).items,
				...(await People.findCursor({ where })).items,
				await People.patch(id, { points: 1 }),
				await People.increment(id, { points: 1 }),
			];
			expect(given).toHaveLength(6);
			for (const one of given) {
				expect(JSON.stringify(one)).toContain("São");
				expect(JSON.stringify(one)).not.toContain("folded");
			}
			const [raw] = await provider.findMany({
				entity: Person,
				name: "PersonRepository",
				unique: ["id"],
				env: {},
			} as unknown as RepositoryContext);
			expect(Object.keys(raw ?? {}).join()).not.toContain("folded");
		});

		it("a search gives what foldText says, over any text (#660)", async () => {
			const { People } = await ready();
			const names = [
				...["São Paulo", "sa\u0303o", "SAO", "saz", "sb", "Straße", "STRASSEN"],
				...[
					"İzmir",
					"izmir",
					"Izmir",
					"ızmir",
					"が",
					"か",
					"ガ",
					"한",
					"하",
					"ᄒ",
				],
				...["%", "_", "\\", "'", '"', "a%b", "a_b", "a\\b", "axb", "", " "],
				...["\u{1F600}", "\u{10ffff}", "\ud7ff", "\ue000", "ΟΔΟΣ", "οδός"],
				...["e\u0301", "\u0301", "ﬁ", "Å", "Å"],
			];
			for (const one of names) await People.create({ tenant: "t", name: one });
			for (const search of names) {
				if (foldText(search) === "") continue;
				const wanted = foldText(search);
				for (const [operator, meets] of [
					["startsWith", (one: string) => foldText(one).startsWith(wanted)],
					["contains", (one: string) => foldText(one).includes(wanted)],
				] as const) {
					const where = { name: { [operator]: search } } as never;
					const found = (await People.findMany({ where })).map(
						(one) => one.name,
					);
					expect([operator, search, found]).toEqual([
						operator,
						search,
						names.filter(meets),
					]);
					expect(await People.count({ where })).toBe(found.length);
				}
				for (const [operator, meets] of [
					["startsWith", (one: string) => one.startsWith(search)],
					["contains", (one: string) => one.includes(search)],
				] as const) {
					const where = { name: { [operator]: search, exact: true } } as never;
					expect(
						(await People.findMany({ where })).map((one) => one.name),
					).toEqual(names.filter(meets));
				}
			}
		});

		it("rows stored before it are never missed: refused, then filled (#660)", async () => {
			const store = await open();
			// The table and the rows of a version that searched nothing.
			const plain = drizzleTableOf(Person, { dialect: store.dialect });
			const before = appOf(providerOn(store, plain), {});
			await before.migrate({ mode: "apply" });
			const Old = before.repositories.People;
			for (const one of ["São", "Porto", "SÃO TOMÉ"])
				await Old.create({ tenant: "t", name: one });
			await Old.delete((await Old.findMany({}))[1] as Person);

			const app = appOf(providerOn(store, tableOf(store.dialect)));
			const { People } = app.repositories;
			const where = { name: { startsWith: "sao" } } as const;
			// What is read by any other means goes on, before the column too.
			expect(await People.findMany({})).toHaveLength(2);

			const check = await app.migrate({ mode: "check" });
			expect(check.entities.Person?.textFilled).toBe(3);
			await store.run("ALTER TABLE person ADD COLUMN name_folded text");
			await store.run("ALTER TABLE person ADD COLUMN nick_folded text");
			for (const read of [
				() => People.findMany({ where }),
				() => People.count({ where }),
				() => People.findMany({ where: { or: [{ name: { contains: "a" } }] } }),
			]) {
				const error = await reasonOf(read());
				expect(error).toBeInstanceOf(InvalidRepositoryQuery);
				expect(error.details.reason).toContain("app.migrate");
			}
			// A row written meanwhile has it, and the others are still told.
			await People.create({ tenant: "t", name: "Sãozinho" });
			expect(await reasonOf(People.count({ where }))).toBeDefined();
			// The key that no row lacks can be searched.
			expect(await People.count({ where: { nick: { contains: "a" } } })).toBe(
				0,
			);

			const report = await app.migrate({ mode: "apply" });
			expect(report.entities.Person?.textFilled).toBe(3);
			expect(
				(await People.findMany({ where })).map(({ name }) => name),
			).toEqual(["São", "SÃO TOMÉ", "Sãozinho"]);
			expect((await keptIn(store)).map(([, kept]) => kept)).toEqual([
				"sao",
				"porto",
				"sao tome",
				"saozinho",
			]);
			// Nothing is left for another run, which changes nothing.
			for (const mode of ["check", "apply"] as const) {
				expect((await app.migrate({ mode })).entities.Person?.textFilled).toBe(
					0,
				);
			}
		});

		it("what a transaction saw and rolled back is not remembered (#660)", async () => {
			const { store, provider, People } = await ready();
			const transaction = provider.transaction as NonNullable<
				typeof provider.transaction
			>;
			const { id } = await People.create({ tenant: "t", name: "São" });
			await store.run("UPDATE person SET name_folded = NULL");
			const where = { name: { contains: "sao" } } as const;
			const context = { entity: Person, name: "People", unique: ["id"] };
			await expect(
				transaction(async (inside) => {
					const patch = inside.patch as NonNullable<typeof inside.patch>;
					await patch.call(inside, context as never, id, { name: "São" });
					expect(await inside.count(context as never, { where })).toBe(1);
					throw new Error("undone");
				}),
			).rejects.toThrow("undone");
			expect((await keptIn(store))[0]?.slice(0, 2)).toEqual(["São", null]);
			for (const read of [
				() => People.count({ where }),
				() =>
					transaction((inside) => inside.count(context as never, { where })),
			])
				expect((await reasonOf(read())).details.reason).toContain(
					"app.migrate",
				);
		});

		it("the columns are committed before the indexes, and a stop between them goes on (#660)", async () => {
			const store = await open();
			const plain = drizzleTableOf(Person, { dialect: store.dialect });
			const before = appOf(providerOn(store, plain), {});
			await before.migrate({ mode: "apply" });
			await before.repositories.People.create({ tenant: "t", name: "É" });
			const table = tableOf(store.dialect);
			// A name taken by a table stops the first of the indexes.
			await store.run("CREATE TABLE person_name_folded_pending (id text)");
			await store.run("CREATE TABLE person_nick_folded_pending (id text)");
			await expect(
				appOf(providerOn(store, table)).migrate({ mode: "apply" }),
			).rejects.toThrow();
			expect((await keptIn(store))[0]?.slice(0, 2)).toEqual(["É", null]);
			await store.run("DROP TABLE person_name_folded_pending");
			await store.run("DROP TABLE person_nick_folded_pending");
			const report = await appOf(providerOn(store, table)).migrate({
				mode: "apply",
			});
			expect(report.entities.Person?.textFilled).toBe(1);
			const made = await store.all(
				store.dialect === "sqlite"
					? "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_pending'"
					: "SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE '%_pending'",
			);
			expect(made).toHaveLength(2);
		});

		it("a run repairs what was written around the provider (#660)", async () => {
			const { store, app, People } = await ready();
			for (const one of ["Ana", "Bia", "Caio"])
				await People.create({ tenant: "t", name: one, nick: one });
			await store.run("UPDATE person SET name = 'Zoé' WHERE name = 'Ana'");
			await store.run("UPDATE person SET nick = NULL WHERE nick = 'Bia'");
			const check = await app.migrate({ mode: "check" });
			expect(check.entities.Person?.textFilled).toBe(2);
			expect(
				(await app.migrate({ mode: "apply", pageSize: 1 })).entities.Person
					?.textFilled,
			).toBe(2);
			expect(await keptIn(store)).toEqual([
				["Zoé", "zoe", "Ana", "ana"],
				["Bia", "bia", null, null],
				["Caio", "caio", "Caio", "caio"],
			]);
		});

		if (name !== "sqlite")
			it("a text too long for the index names the row, and not the text (#660)", async () => {
				const { store, app, People } = await ready();
				// Random, so that Postgres cannot compress it under the limit.
				const long = Array.from({ length: 200 }, () =>
					crypto.randomUUID(),
				).join("");
				await store.run("DROP INDEX person_by_name");
				await store.run("DROP INDEX person_by_tenant_name");
				const { id } = await People.create({ tenant: "t", name: long });
				await store.run("UPDATE person SET name_folded = NULL");
				const error = await reasonOf(app.migrate({ mode: "apply" }));
				expect(error.details.reason).toContain(id);
				expect(error.details.reason).toContain("too long for an index");
				expect(error.message).not.toContain(long.slice(0, 36));
			});

		it("a write during the fill is not written over (#660)", async () => {
			const { store, People, app } = await ready();
			for (let made = 0; made < 40; made += 1)
				await People.create({ tenant: "t", name: `É ${made}` });
			await store.run("UPDATE person SET name_folded = NULL");
			const people = await People.findMany({});
			await Promise.all([
				app.migrate({ mode: "apply", pageSize: 7 }),
				...people.map(({ id }, at) => People.patch(id, { name: `Ñ ${at}` })),
			]);
			expect(await keptIn(store)).toEqual(
				people.map((_, at) => [`Ñ ${at}`, `n ${at}`, null, null]),
			);
		});

		it("a renamed key takes its folded text along, or leaves none (#660)", async () => {
			const store = await open();
			const old = appOf(providerOn(store, tableOf(store.dialect)));
			await old.migrate({ mode: "apply" });
			await old.repositories.People.create({
				tenant: "t",
				name: "É",
				nick: "Zé",
			});
			const lock = schemaLockOf(old.describe());
			const next = PersonV2 as unknown as typeof Person;
			const table = drizzleTableOf(next, {
				dialect: store.dialect,
				text: ["title"],
				indexes: { byName: { where: [], startsWith: "title" } },
			} as never);
			const app = appOf(
				providerOn(store, table),
				{
					text: ["title"],
					indexes: { byName: { where: [], startsWith: "title" } },
				},
				next,
			);
			await app.migrate({ mode: "apply", lock });
			const columns = await store.all(
				store.dialect === "sqlite"
					? "SELECT name FROM pragma_table_info('person')"
					: "SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'person' AND table_schema = current_schema()",
			);
			const names = columns.map((row) => String(row.name));
			expect(names.filter((column) => column.endsWith("_folded"))).toEqual([
				"title_folded",
			]);
			expect(
				await store.all("SELECT title, title_folded, alias FROM person"),
			).toEqual([{ title: "É", title_folded: "e", alias: "Zé" }]);
			const made = await store.all(
				store.dialect === "sqlite"
					? "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_pending'"
					: "SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE '%_pending' AND schemaname = current_schema()",
			);
			expect(made.map((row) => row.name)).toEqual(["person_title_folded_pending"]);
		});

		it("a plan the journal has still brings the column and its indexes (#660)", async () => {
			const store = await open();
			const v1 = PersonV1 as unknown as typeof Person;
			const plainOf = (entity: typeof Person) =>
				drizzleTableOf(entity, { dialect: store.dialect });
			await appOf(providerOn(store, plainOf(v1)), {}, v1).migrate({
				mode: "apply",
			});
			const lock = schemaLockOf(
				appOf(providerOn(store, plainOf(v1)), {}, v1).describe(),
			);
			for (const options of [{ migrations: "apply" }, APPLY]) {
				const plain = appOf(providerOn(store, plainOf(Person), options), {});
				await plain.migrate({ mode: "apply", lock });
				await plain.repositories.People.create({ tenant: "t", name: "É" });
			}
			const app = appOf(
				providerOn(store, tableOf(store.dialect), { migrations: "apply" }),
			);
			const report = await app.migrate({ mode: "apply", lock });
			expect(report.entities.Person).toMatchObject({
				alreadyApplied: false,
				textFilled: 2,
			});
			expect(
				(await app.migrate({ mode: "apply", lock })).entities.Person,
			).toMatchObject({ alreadyApplied: true, textFilled: 0 });
			const made = await store.all(
				store.dialect === "sqlite"
					? "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'person_%' ORDER BY name"
					: "SELECT indexname AS name FROM pg_indexes WHERE indexname LIKE 'person_by%' OR indexname LIKE '%_pending' ORDER BY 1",
			);
			expect(made.map((row) => row.name)).toEqual([
				"person_by_name",
				"person_by_tenant_name",
				"person_name_folded_pending",
				"person_nick_folded_pending",
			]);
		});

		it("in a file, the DDL comes first and the fill in the next run (#660)", async () => {
			const store = await open();
			const plain = drizzleTableOf(Person, { dialect: store.dialect });
			const before = appOf(providerOn(store, plain), {});
			await before.migrate({ mode: "apply" });
			await before.repositories.People.create({ tenant: "t", name: "É" });
			const dir = await mkdtemp(join(tmpdir(), "afora-text-"));
			const file = join(dir, "0001.sql");
			try {
				const app = appOf(
					providerOn(store, tableOf(store.dialect), { migrations: { file } }),
				);
				const first = await app.migrate({ mode: "apply" });
				expect(first.entities.Person?.deferred).toBe(true);
				const ddl = await readFile(file, "utf8");
				expect(ddl).toContain('ADD COLUMN "name_folded" text');
				for (const statement of ddl.split("--> statement-breakpoint"))
					await store.run(statement);
				const second = await app.migrate({ mode: "apply" });
				expect(second.entities.Person).toMatchObject({
					deferred: false,
					textFilled: 1,
				});
				expect((await keptIn(store))[0]?.slice(0, 2)).toEqual(["É", "e"]);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});

		it("without migrations, a run fills, or says what column is missing (#660)", async () => {
			const store = await open();
			const plain = drizzleTableOf(Person, { dialect: store.dialect });
			await appOf(providerOn(store, plain), {}).migrate({ mode: "apply" });
			const app = appOf(providerOn(store, tableOf(store.dialect), {}));
			const error = await reasonOf(app.migrate({ mode: "apply" }));
			expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
			expect(error.details.reason).toContain('no column "name_folded"');
		});

		it("a table of your own keeps it only for the keys the provider declares (#660)", async () => {
			const store = await open();
			const columns = (kind: typeof lite.text | typeof pg.text) => ({
				id: (kind as typeof lite.text)().primaryKey(),
				createdAt: (kind as typeof lite.text)(),
				updatedAt: (kind as typeof lite.text)(),
				deletedAt: (kind as typeof lite.text)(),
				expiresAt: (kind as typeof lite.text)(),
				tenant: (kind as typeof lite.text)(),
				name: (kind as typeof lite.text)("full_name"),
				nick: (kind as typeof lite.text)(),
				secret: (kind as typeof lite.text)(),
				search: (kind as typeof lite.text)("full_name_folded"),
				// A sensitive value has no other copy, whatever the table has.
				hidden: (kind as typeof lite.text)("secret_folded"),
			});
			await store.run(
				'CREATE TABLE own (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, "expiresAt" text, tenant text, full_name text, nick text, secret text, full_name_folded text, secret_folded text, points integer)',
			);
			const table =
				store.dialect === "sqlite"
					? lite.sqliteTable("own", {
							...columns(lite.text),
							points: lite.integer(),
						})
					: pg.pgTable("own", {
							...(columns(pg.text) as never as Record<string, never>),
							points: pg.integer(),
						});
			const rows = () =>
				store.all(
					"SELECT full_name_folded, secret_folded FROM own ORDER BY id",
				);
			// Until the provider declares it, the column is the application's: no
			// write gives it a folded text, whatever a repository declares.
			const before = providerOn(store, table, {});
			for (const options of [{}, undefined]) {
				const Old = appOf(before, options).repositories.People;
				const old = await Old.create({ tenant: "t", name: "Ó", points: 1 });
				await Old.update(old);
				await Old.patch(old.id, { name: "Ú" });
				await Old.increment(old.id, { points: 1 });
				expect(await rows()).toEqual([
					{ full_name_folded: null, secret_folded: null },
				]);
				await store.run("UPDATE own SET full_name_folded = 'mine'");
				const context = { entity: Person, name: "People" } as never;
				expect(await before.fillText?.(context)).toBeUndefined();
				expect((await rows())[0]?.full_name_folded).toBe("mine");
				if (options === undefined) {
					const refused = await reasonOf(
						Old.count({ where: { name: { contains: "e" } } }),
					);
					expect(refused).toBeInstanceOf(InvalidRepositoryQuery);
					expect(refused.details.reason).toContain("drizzleProvider");
				}
				await store.run("DELETE FROM own");
			}

			const { People } = appOf(
				providerOn(store, table, { text: { Person: ["name"] } }),
			).repositories;
			await People.create({ tenant: "t", name: "É", secret: "Shh" });
			expect(await rows()).toEqual([
				{ full_name_folded: "e", secret_folded: null },
			]);
			for (const [given, message] of [
				[["name"], "Expected text"],
				[{ Other: ["name"] }, "not in tables"],
				[{ Person: "name" }, "a list of keys"],
			] as const)
				expect(() =>
					providerOn(store, table, { text: given as never }),
				).toThrow(message);
			for (const [key, message] of [
				["other", "no column of the table"],
				["secret", "sensitive"],
				["points", "does not hold a text"],
				["nick", 'no column "nick_folded"'],
			] as const) {
				const wrong = await reasonOf(
					appOf(
						providerOn(store, table, { text: { Person: [key] } }),
						{},
					).repositories.People.count(),
				);
				expect(wrong.details.reason).toContain(message);
			}
			expect(await People.count({ where: { name: { contains: "e" } } })).toBe(
				1,
			);
			const error = await reasonOf(
				People.count({ where: { nick: { contains: "e" } } }),
			);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
			expect(error.details.reason).toContain('no column "nick_folded"');
		});

		it("a whole update clears a column of no key, by any name, as on 27.1 (#660)", async () => {
			const store = await open();
			const textColumn = (store.dialect === "sqlite"
				? lite.text
				: pg.text) as unknown as typeof lite.text;
			const columns = {
				id: textColumn().primaryKey(),
				createdAt: textColumn(),
				updatedAt: textColumn(),
				name: textColumn(),
				kept: textColumn("name_folded"),
				legacy: textColumn(),
			};
			await store.run(
				'CREATE TABLE plain (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, name text, name_folded text, legacy text)',
			);
			const table =
				store.dialect === "sqlite"
					? lite.sqliteTable("plain", columns)
					: pg.pgTable("plain", columns as never);
			class Plain extends entityOf(
				blueprintOf((ctx) => ({ name: ctx.string })),
				{ name: "Plain" },
			) {}
			const { Plains } = applicationOf({
				name: "plain",
				entities: { Plain },
				repositories: {
					Plains: repositoryOf({
						entity: Plain,
						provider: drizzleProvider({
							db: store.db,
							tables: { Plain: table } as never,
						}),
						actions: ["create", "update"],
					}),
				},
			}).repositories;
			const made = await Plains.create({ name: "É" });
			await store.run("UPDATE plain SET name_folded = 'mine', legacy = 'mine'");
			await Plains.update(made);
			expect(
				await store.all("SELECT name, name_folded, legacy FROM plain"),
			).toEqual([{ name: "É", name_folded: null, legacy: null }]);
		});

		it("a repository that searches nothing over the table keeps it too (#660)", async () => {
			const { store, provider } = await ready();
			const { People } = appOf(provider, {}).repositories;
			await People.create({ tenant: "t", name: "É" });
			expect((await keptIn(store))[0]?.slice(0, 2)).toEqual(["É", "e"]);
		});

		it("a search stays in its tenant (#660)", async () => {
			const store = await open();
			const provider = providerOn(
				store,
				tableOf(store.dialect, { scope: "tenant" }),
			);
			const app = appOf(provider, {
				text,
				indexes,
				scope: { key: "tenant", context: "tenant" },
			});
			await app.migrate({ mode: "apply" });
			const contextOf = (value: string) =>
				({
					entity: Person,
					name: "PersonRepository",
					unique: ["id"],
					scope: { key: "tenant", value },
					text,
					env: {},
				}) as unknown as RepositoryContext;
			const createdAt = "2027-01-01T00:00:00.000Z";
			for (const [id, tenant] of [
				["a", "one"],
				["b", "two"],
			] as const)
				await provider.insert(contextOf(tenant), {
					id,
					tenant,
					createdAt,
					name: "São",
				});
			for (const search of [
				{ name: { startsWith: "sa" } },
				{ or: [{ name: { contains: "ao" } }, { nick: { contains: "a" } }] },
			]) {
				expect(
					(
						await provider.findMany(contextOf("two"), {
							where: { ...search, tenant: "two" },
						})
					).map(({ id }) => id),
				).toEqual(["b"]);
			}
		});

		it("the start of a text is read by its index, and so is what is not filled (#660)", async () => {
			const { store, People } = await ready();
			await People.create({ tenant: "t", name: "São" });
			if (store.dialect === "postgres" && name === "pglite")
				await store.run("SET enable_seqscan = off");
			else if (store.dialect === "postgres") return;
			const collate = store.dialect === "sqlite" ? "" : ' COLLATE "C"';
			const plan = async (where: string) =>
				JSON.stringify(
					await store.all(
						`EXPLAIN ${store.dialect === "sqlite" ? "QUERY PLAN " : ""}SELECT id FROM person WHERE ${where}`,
					),
				);
			expect(
				await plan(
					`name_folded${collate} >= 'sa' AND name_folded${collate} < 'sb'`,
				),
			).toContain("person_by_name");
			expect(await plan("name IS NOT NULL AND name_folded IS NULL")).toMatch(
				/person_(name_folded_pending|by_name)/,
			);
		});
	});
}

describe("drizzleTableOf with text", () => {
	it("a table without it is the one it was (#660)", async () => {
		for (const dialect of ["sqlite", "postgres"] as const) {
			const names = (options: object) =>
				Object.keys(drizzleTableOf(Person, { dialect, ...options } as never));
			expect(names({})).toEqual(names({ text: [] }));
			expect(names({ text }).filter((key) => !names({}).includes(key))).toEqual(
				["name_folded", "nick_folded"],
			);
		}
	});

	it("refuses what it cannot keep (#660)", () => {
		class Named extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, name_folded: ctx.string })),
			{ name: "Named" },
		) {}
		for (const [entity, options, expected] of [
			[Person, { text: "name" }, "a list"],
			[Person, { text: ["nope"] }, "not a key"],
			[Person, { text: ["points"] }, "does not hold a text"],
			[Person, { text: ["secret"] }, "sensitive"],
			[Named, { text: ["name"] }, "another key has"],
			[Person, { indexes: { a: { where: [], startsWith: "name" } } }, "text"],
			[
				Person,
				{
					text: ["name"],
					indexes: { a: { where: [], startsWith: "name", orderBy: "name" } },
				},
				"not both",
			],
		] as const) {
			let reason = "";
			try {
				drizzleTableOf(entity, { dialect: "sqlite", ...options } as never);
			} catch (error) {
				reason = (error as { details: { reason: string } }).details.reason;
			}
			expect(reason).toContain(expected);
		}
	});
});
