/*
 * The SQL the package sends on SQLite and Postgres, statement by statement
 * (#681): the dialects are told apart by one object each, and what SQLite and
 * Postgres receive stays as it was. Update the snapshot only on purpose.
 */
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blueprintBuilderOf, entityOf, Serial, Std } from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { localizedPluginOf } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as bunSqlite } from "drizzle-orm/bun-sqlite";
import * as pg from "drizzle-orm/pg-core";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import * as lite from "drizzle-orm/sqlite-core";
import { drizzle as sqliteProxy } from "drizzle-orm/sqlite-proxy";
import { createStatementsOf, declaredIndexesOf } from "./create-table";
import {
	type DrizzleDialect,
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "./index";

setDefaultTimeout(60_000);

// biome-ignore lint/suspicious/noExplicitAny: entities, tables and providers of either dialect
type Any = any;

const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);

class Doc extends entityOf(
	blueprintOf((ctx) => ({
		tenant: ctx.string,
		slug: ctx.string,
		title: ctx.string,
		body: ctx.optional.string,
		votes: ctx.optional.integer,
		price: ctx.optional.number,
		flag: ctx.optional.boolean,
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
		caption: ctx.optionalOf(ctx.localizedOf(ctx.string)),
		rank: ctx.optionalOf(ctx.localizedOf(ctx.integer)),
		money: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		due: ctx.optional.dateTime,
		day: ctx.optional.date,
	})),
	{
		name: "Doc",
		versioned: true,
		expires: { after: { days: 400 } },
		unique: ["slug"],
	},
) {}

class Tally extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, hits: ctx.integer })),
	{ name: "Tally", unique: ["name"] },
) {}

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ folder: ctx.string, number: ctx.integer })),
	{ name: "Ticket", id: Serial },
) {}

const indexes = {
	byTitle: { where: ["tenant"], orderBy: "title" },
	byStart: { where: ["tenant"], startsWith: "title" },
	byCaption: { where: ["tenant"], orderBy: "caption.pt" },
	byId: { where: ["votes"], orderBy: "id" },
	words: { where: [], search: ["title", "body"], language: "english" },
} as const;

const tablesOf = (dialect: DrizzleDialect) => ({
	Doc: drizzleTableOf(Doc, {
		dialect,
		scope: "tenant",
		text: ["title"],
		indexes,
	}),
	Tally: drizzleTableOf(Tally, { dialect }),
	Ticket: drizzleTableOf(Ticket, { dialect }),
	afora_sequences: drizzleSequencesTable(dialect),
});

const contextOf = (
	entity: unknown,
	name: string,
	unique: string[],
	more: Partial<RepositoryContext> = {},
): RepositoryContext =>
	({ entity, name, unique, env: {}, ...more }) as RepositoryContext;

const docs = (tenant?: string) =>
	contextOf(Doc, "Doc", ["id", "slug"], {
		scope: { key: "tenant", ...(tenant ? { value: tenant } : {}) },
		expiry: { key: "expiresAt" },
		indexes: indexes as never,
		text: ["title"],
	});
const tallies = contextOf(Tally, "Tally", ["id", "name"]);
const talliesById = contextOf(Tally, "Tally", ["id"]);
const tickets = contextOf(Ticket, "Ticket", ["id"]);
const numbered = contextOf(Ticket, "Ticket", ["id"], {
	sequences: { number: { per: "folder" } } as never,
});

const uid = (n: number) =>
	`0190a1b2-c3d4-7e5f-8a9b-${String(n).padStart(12, "0")}`;
const past = "2020-01-02T03:04:05.000Z";
const later = "2099-01-02T03:04:05.000Z";

const doc = (n: number, more: Record<string, unknown> = {}) => ({
	id: uid(n),
	createdAt: past,
	tenant: "acme",
	slug: `doc-${n}`,
	title: `Título ${n}`,
	version: 1,
	...more,
});

interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: DrizzleProviderOptions["db"];
	readonly sent: string[];
	run(statement: string): Promise<unknown>;
}

const closing: (() => unknown)[] = [];
afterAll(async () => {
	for (const close of closing) await close();
});

const isNow = (text: string): boolean =>
	/^\d{4}-\d{2}-\d{2}T/.test(text) &&
	Math.abs(Date.parse(text) - Date.now()) < 3_600_000;

/** A statement and its values, without what changes from run to run. */
const logged = () => {
	const sent: string[] = [];
	const stable = (value: unknown): unknown => {
		if (value instanceof Date) return stable(value.toISOString());
		if (typeof value === "string" && isNow(value)) return "<now>";
		return typeof value === "bigint" ? `${value}n` : value;
	};
	return {
		sent,
		logger: {
			logQuery: (query: string, params: unknown[]) => {
				const text = query.replace(/afora_s([pq])_\d+/g, "afora_s$1_N");
				sent.push(
					params.length === 0
						? text
						: `${text} ${JSON.stringify(params.map(stable))}`,
				);
			},
		},
	};
};

const sqliteStore = (): Store => {
	const database = new Database(":memory:");
	const { sent, logger } = logged();
	return {
		dialect: "sqlite",
		db: bunSqlite(database, { logger }),
		sent,
		run: async (statement) => database.run(statement),
	};
};

/** SQLite through an asynchronous driver, whose transactions are its own. */
const proxyStore = (): Store => {
	const database = new Database(":memory:");
	const { sent, logger } = logged();
	return {
		dialect: "sqlite",
		db: sqliteProxy(
			async (query, params, method) => {
				const statement = database.query(query);
				if (method === "run") {
					statement.run(...(params as string[]));
					return { rows: [] };
				}
				const rows = statement.values(...(params as string[]));
				return { rows: method === "get" ? (rows[0] as unknown[]) : rows };
			},
			{ logger },
		),
		sent,
		run: async (statement) => database.run(statement),
	};
};

const postgresStore = (): Store => {
	const client = new PGlite();
	closing.push(() => client.close());
	const { sent, logger } = logged();
	return {
		dialect: "postgres",
		db: pgliteDrizzle(client, { logger }),
		sent,
		run: (statement) => client.exec(statement),
	};
};

const stores = {
	sqlite: sqliteStore,
	"sqlite-proxy": proxyStore,
	pglite: postgresStore,
};

/** Runs `work`; a failure is written among the statements. */
const attempt = async (store: Store, work: () => Promise<unknown>) => {
	try {
		await work();
	} catch (error) {
		const { name, details } = error as {
			name: string;
			details?: { key?: unknown };
		};
		store.sent.push(`-> ${name} ${details?.key ?? ""}`.trim());
	}
};

const plan = (entity: string, changes: Any[] = [], destructive = false) => ({
	entity,
	changes,
	destructive,
});

/** Every operation of the provider, over tables it creates. */
async function operations(store: Store): Promise<void> {
	const provider = drizzleProvider({
		db: store.db,
		tables: tablesOf(store.dialect) as never,
		migrations: "apply",
		createTables: true,
	}) as Any;
	const step = (label: string, work: () => Promise<unknown>) => {
		store.sent.push(`## ${label}`);
		return attempt(store, work);
	};
	await step("migrate", async () => {
		await provider.migrate(docs(), plan("Doc"));
		await provider.migrate(tallies, plan("Tally"));
		await provider.migrate(numbered, plan("Ticket"));
	});
	await step("ping", () => provider.ping());
	await step("journal", async () => {
		await provider.journal.applied("Doc", "a", docs());
		const entry = {
			entity: "Doc",
			plan: plan("Doc"),
			checksum: "a",
			appliedAt: past,
		};
		await provider.journal.record(entry);
		await provider.journal.record(entry);
		await provider.journal.applied("Doc", "a", docs());
	});
	const acme = docs("acme");
	await step("insert", async () => {
		await provider.insert(
			acme,
			doc(1, {
				body: "one two",
				votes: 3,
				price: 1.5,
				flag: true,
				tags: ["a"],
				caption: { pt: "um", en: "one" },
				rank: { pt: 1, en: 2 },
				money: { amount: "10.50", currency: "BRL" },
				due: past,
				day: "2020-01-02",
				expiresAt: later,
			}),
		);
		await provider.insert(acme, doc(2));
		await provider.insert(tallies, {
			id: uid(20),
			createdAt: past,
			name: "a",
			hits: 1,
		});
		await provider.insert(tickets, { createdAt: past, folder: "f", number: 1 });
	});
	await step("insert taken", () =>
		provider.insert(acme, doc(3, { slug: "doc-1" })),
	);
	await step("insert numbered", async () => {
		await provider.insert(numbered, { createdAt: past, folder: "f" });
		await provider.insert(numbered, { createdAt: past, folder: "f" });
		await provider.insert(numbered, {
			createdAt: past,
			folder: "f",
			number: 9,
		});
	});
	await step("findOne", async () => {
		await provider.findOne(acme);
		await provider.findOne(acme, { where: { id: uid(1) } });
		await provider.findOne(tickets, { where: { id: 1 } });
		await provider.findOne(tickets, { where: { id: 2 ** 70 } });
	});
	const wheres: Record<string, unknown> = {
		equal: { slug: "doc-1", votes: 3, flag: true },
		in: { slug: { in: ["doc-1", "doc-2", null] }, votes: { in: [] } },
		not: { slug: { not: "doc-1" }, votes: { not: 1 } },
		missing: { body: null },
		tenant: { tenant: "acme" },
		tenants: { tenant: { in: ["acme", 7] } },
		range: {
			votes: { gt: 1, lte: 2 ** 40 },
			price: { gte: 1.5 },
			slug: { gte: "a", lt: "z" },
		},
		ids: { id: { gt: uid(0) } },
		due: { due: { gt: past }, day: { lte: "2020-02-01" } },
		startsWith: { title: { startsWith: "Tí" } },
		startsExact: { title: { startsWith: "Tí", exact: true } },
		contains: { title: { contains: "tul" } },
		containsExact: { slug: { contains: "oc", exact: true } },
		or: { or: [{ votes: 3 }, { flag: false }] },
		localized: { "caption.pt": "um", "rank.pt": { gt: 0 } },
		localizedIn: { "caption.en": { in: ["one"] } },
		localizedNot: { "caption.en": { not: "two" } },
		localizedText: { "caption.pt": { startsWith: "u", exact: true } },
		localizedHeld: { "caption.pt": { contains: "u", exact: true } },
	};
	for (const [label, where] of Object.entries(wheres))
		await step(`where ${label}`, () => provider.findMany(acme, { where }));
	await step("order", async () => {
		await provider.findMany(acme, { orderBy: [{ key: "title" }] });
		await provider.findMany(acme, {
			orderBy: [{ key: "votes", direction: "desc" }, { key: "caption.pt" }],
		});
		await provider.findMany(acme, {
			orderBy: [{ key: "id", direction: "desc" }],
			withDeleted: true,
			withExpired: true,
		});
		await provider.findMany(acme, {
			orderBy: [{ key: "id" }, { key: "title" }],
			offset: 1,
		});
		await provider.findMany(acme, { limit: 2, offset: 1 });
	});
	await step("cursor", async () => {
		const orderBy = [
			{ key: "title" },
			{ key: "votes", direction: "desc" },
			{ key: "caption.pt" },
			{ key: "id" },
		];
		await provider.findMany(acme, {
			orderBy,
			after: ["a", 3, "um", uid(1)],
			limit: 2,
		});
		await provider.findMany(acme, {
			orderBy,
			after: [null, null, null, uid(1)],
		});
		await provider.findMany(acme, {
			orderBy: [{ key: "caption.pt", direction: "desc" }],
			after: ["um"],
		});
		await provider.findMany(acme, {
			orderBy: [{ key: "title" }],
			after: ["a\0"],
		});
		await provider.findMany(acme, {
			orderBy: [{ key: "due" }],
			after: ["not a date"],
		});
	});
	await step("group", async () => {
		await provider.findMany(acme, { group: { key: "votes", limit: 2 } });
		await provider.findMany(acme, { group: { key: "votes", count: true } });
	});
	await step("lock", () =>
		provider.findMany(acme, { where: { id: uid(1) }, lock: true }),
	);
	await step("search", async () => {
		const search = {
			keys: ["title", "body"],
			words: ["one", "two"],
			language: "english",
		};
		await provider.findMany(acme, { search, limit: 2 });
		await provider.count(acme, { search });
	});
	await step("count", () => provider.count(acme, { where: { votes: 3 } }));
	await step("aggregate", async () => {
		await provider.aggregate(
			acme,
			{},
			{
				by: [],
				give: [
					{ give: "count", key: "title" },
					{ give: "distinct", key: "body" },
					{ give: "sum", key: "votes", integer: true },
					{ give: "sum", key: "price" },
					{ give: "min", key: "title" },
					{ give: "max", key: "due" },
					{ give: "sum", key: "money", part: "amount" },
					{ give: "distinct", key: "money", part: "currency" },
				],
				limit: 10,
			},
		);
		const offsets = [
			{ from: 0, seconds: -7200 },
			{ from: 100, seconds: -10800 },
			{ from: 200, seconds: -7200 },
		];
		for (const every of ["hour", "day", "week", "month", "year"])
			await provider.aggregate(
				acme,
				{ where: { votes: 3 } },
				{
					by: [
						{ key: "flag" },
						{ key: "slug" },
						{ key: "money", part: "currency" },
						{ key: "due", every, offsets },
						{ key: "day", every: every === "hour" ? "day" : every },
					],
					give: [{ give: "min", key: "money", part: "amount" }],
					limit: 10,
				},
			);
		await provider.aggregate(
			acme,
			{},
			{ by: [{ key: "tags" }], give: [], limit: 1 },
		);
	});
	await step("update", async () => {
		await provider.update(acme, doc(2, { version: 2 }), {
			expectedVersion: 1,
		});
		await provider.update(acme, doc(2, { version: 3 }), {
			expectedVersion: 2,
		});
		await provider.update(acme, doc(2), { expectedVersion: 7 });
	});
	await step("update taken", () =>
		provider.update(acme, doc(2, { slug: "doc-1" })),
	);
	await step("update another tenant", () =>
		provider.update(docs("other"), doc(2)),
	);
	await step("update missing", () => provider.update(acme, doc(9)));
	await step("increment", () =>
		provider.increment(acme, uid(1), { votes: 1 }, { set: { title: "B" } }),
	);
	await step("increment missing", () =>
		provider.increment(acme, uid(9), { votes: 1 }),
	);
	await step("increment create expiring", () =>
		provider.increment(
			acme,
			uid(4),
			{ votes: 1 },
			{ create: doc(4, { votes: 1, expiresAt: later }) },
		),
	);
	await step("increment create unique", async () => {
		const create = { name: "b", hits: 1, createdAt: past };
		await provider.increment(tallies, uid(21), { hits: 1 }, { create });
		await provider.increment(tallies, uid(21), { hits: 1 }, { create });
	});
	await step("increment create by id", () =>
		provider.increment(
			talliesById,
			uid(22),
			{ hits: 1 },
			{ create: { name: "c", hits: 1, createdAt: past } },
		),
	);
	await step("patch", () =>
		provider.patch(
			acme,
			uid(1),
			{ title: "C" },
			{ where: { votes: { gt: 0 } }, clear: ["body"], versioned: true },
		),
	);
	await step("patch unique", () =>
		provider.patch(acme, uid(1), { slug: "doc-2" }),
	);
	await step("writeMany", async () => {
		await provider.writeMany(
			acme,
			{ where: { flag: true } },
			{ limit: 5, set: { title: "D" }, deltas: { votes: 1 }, versioned: true },
		);
		await provider.writeMany(
			acme,
			{ where: { flag: true } },
			{ limit: 0, deltas: { votes: 1 } },
		);
		await provider.writeMany(
			acme,
			{ where: { votes: { gt: 100 } } },
			{ limit: 5, remove: true },
		);
	});
	await step("remove", async () => {
		await provider.remove(acme, uid(2), { expectedVersion: 1 });
		await provider.remove(docs("other"), uid(2));
		await provider.remove(acme, uid(2));
		await provider.remove(tallies, uid(20));
	});
	await step("transaction", async () => {
		await provider.transaction(async (tx: Any) => {
			await tx.findOne(tallies, { where: { id: uid(21) } });
			await tx.insert(tallies, {
				id: uid(30),
				createdAt: past,
				name: "t",
				hits: 1,
			});
			await tx.insert(numbered, { createdAt: past, folder: "g" });
			await tx.transaction(async (inner: Any) => {
				await inner.remove(tallies, uid(30));
			});
			await attempt(store, () =>
				tx.transaction(async (inner: Any) => {
					await inner.insert(tallies, {
						id: uid(31),
						createdAt: past,
						name: "t",
						hits: 1,
					});
				}),
			);
		});
		await provider.transaction(async (tx: Any) => {
			await tx.insert(tallies, {
				id: uid(32),
				createdAt: past,
				name: "u",
				hits: 1,
			});
			throw new Error("undo");
		});
	});
	await step("fillText", async () => {
		await store.run(`UPDATE "doc" SET "title_folded" = NULL`);
		await provider.findMany(acme, {
			where: { title: { contains: "x" } },
		});
		await provider.fillText(docs(), { pageSize: 1 });
	});
}

/** A table written by hand, as it was and as it is, on either dialect. */
const notesOf = (
	dialect: "sqlite" | "postgres",
	version: 1 | 2,
): Record<string, Any> => {
	const { table, text, integer } =
		dialect === "sqlite"
			? {
					table: lite.sqliteTable as Any,
					text: lite.text as Any,
					integer: lite.integer as Any,
				}
			: {
					table: pg.pgTable as Any,
					text: pg.text as Any,
					integer: pg.integer as Any,
				};
	return {
		Note: table("note", {
			id: text("id").primaryKey(),
			...(version === 1
				? { heading: text("heading"), old: text("old").unique() }
				: {
						title: text("title"),
						code: text("code").unique(),
						size: integer("size").notNull().default(1),
					}),
			secret: text("secret"),
			secretFolded: text("secret_folded"),
		}),
	};
};

class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.optional.string,
		code: ctx.optional.string,
		size: ctx.optional.integer,
		secret: ctx.optional.string,
	})),
	{ name: "Note" },
) {}
const notes = contextOf(Note, "Note", ["id", "code"], {
	schema: {} as never,
});

const changes = [
	{ key: "title", change: "renamed", from: "heading" },
	{ key: "code", change: "added-optional" },
	{ key: "size", change: "added-required" },
	{ key: "old", change: "removed" },
	{ key: "secret", change: "unique-added" },
	{ key: "title", change: "unique-removed" },
	{ key: "a.b", change: "added-optional" },
];

/** `app.migrate` over a table that changed, applied or written to a file. */
async function migrations(store: Store, file?: string): Promise<void> {
	const before = drizzleProvider({
		db: store.db,
		tables: notesOf(store.dialect, 1) as never,
		migrations: "apply",
		createTables: true,
	}) as Any;
	await before
		.migrate(contextOf(Note, "Note", ["id"], {}), plan("Note", []))
		.catch(() => {});
	store.sent.length = 0;
	const tables = {
		Note: notesOf(store.dialect, 2).Note,
	};
	const provider = drizzleProvider({
		db: store.db,
		tables: tables as never,
		migrations: file === undefined ? "apply" : { file },
		schemaVersionColumn: "size",
		createTables: false,
	}) as Any;
	await attempt(store, () =>
		provider.migrate(notes, plan("Note", changes, true)),
	);
}

/** The folded text, the search and the copies in clear of a table that exists. */
async function derived(store: Store): Promise<void> {
	const make = (options: Any) => {
		const tables = {
			Doc: drizzleTableOf(Doc, {
				dialect: store.dialect,
				scope: "tenant",
				...options,
			}),
		};
		return drizzleProvider({
			db: store.db,
			tables: tables as never,
			migrations: "apply",
			createTables: true,
		}) as Any;
	};
	await make({}).migrate(docs(), plan("Doc"));
	for (const [label, options] of [
		["added", { text: ["title"], indexes: { words: indexes.words } }],
		["other keys", { indexes: { words: { where: [], search: ["title"] } } }],
		["gone", {}],
		["gone and removed", {}],
	] as const) {
		store.sent.push(`## ${label}`);
		const removed =
			label === "gone and removed"
				? plan("Doc", [{ key: "body", change: "removed" }], true)
				: plan("Doc");
		await attempt(store, () => make(options).migrate(docs(), removed));
	}
	store.sent.push("## copies in clear");
	await store.run(
		`INSERT INTO "doc" ("id", "createdAt", "tenant", "slug", "title", "version") VALUES ('${uid(1)}', '${past}', 'acme', 's', 'T', 1)`,
	);
	await store.run(`ALTER TABLE "doc" ADD COLUMN "slug_folded" text`);
	await store.run(`ALTER TABLE "doc" ADD COLUMN "slug_words" text`);
	await store.run(`UPDATE "doc" SET "slug_folded" = 's', "slug_words" = 'x'`);
	const provider = make({});
	await attempt(store, async () => {
		const run = await provider.copiesInClear(docs(), { keys: ["slug"] });
		await run?.([{ id: uid(1), values: { slug: "s" } }], {
			apply: true,
			destructive: true,
		});
	});
}

describe("the SQL of SQLite and Postgres is unchanged (#681)", () => {
	for (const [name, storeOf] of Object.entries(stores)) {
		it(`${name}: every operation`, async () => {
			const store = storeOf();
			await operations(store);
			expect(store.sent).toMatchSnapshot();
		});

		it(`${name}: a plan applied`, async () => {
			const store = storeOf();
			await migrations(store);
			expect(store.sent).toMatchSnapshot();
		});

		it(`${name}: a plan written to a file`, async () => {
			const directory = await mkdtemp(join(tmpdir(), "afora-dialect-"));
			closing.push(() => rm(directory, { recursive: true, force: true }));
			const file = join(directory, "0001.sql");
			const store = storeOf();
			await migrations(store, file);
			expect(await readFile(file, "utf8").catch(() => "")).toMatchSnapshot();
			expect(store.sent).toMatchSnapshot();
		});

		it(`${name}: folded text and search`, async () => {
			const store = storeOf();
			await derived(store);
			expect(store.sent).toMatchSnapshot();
		});
	}

	for (const dialect of ["sqlite", "postgres"] as const) {
		const postgres = dialect === "postgres";
		const drizzleDialect = () =>
			(postgres
				? (pgliteDrizzle(new PGlite(), { casing: "snake_case" }) as Any)
				: (bunSqlite(new Database(":memory:"), {
						casing: "snake_case",
					}) as Any)
			).dialect;

		it(`${dialect}: the tables drizzleTableOf gives`, () => {
			const tables = Object.values(tablesOf(dialect));
			const of = drizzleDialect();
			expect(createStatementsOf(tables as never, of)).toMatchSnapshot();
			expect(
				tables.map((table) => declaredIndexesOf(table as never, of)),
			).toMatchSnapshot();
		});

		it(`${dialect}: tables written by hand`, () => {
			const core: Any = postgres ? pg : lite;
			const make = postgres ? pg.pgTable : lite.sqliteTable;
			const bool = postgres
				? pg.boolean("on")
				: lite.integer("on", { mode: "boolean" });
			const bytes: Any = core.customType({ dataType: () => "blob" });
			const parent = (make as Any)("parent", {
				a: core.text("a").notNull(),
				b: core.text("b").notNull(),
			});
			const child = (make as Any)(
				'we"ird',
				{
					id: core.integer("id").notNull(),
					madeAt: core.text().default(sql`CURRENT_TIMESTAMP`),
					quoted: core.text("quoted").default("it's \\ here"),
					nothing: core.text("nothing").default(null as never),
					on: bool.default(true),
					raw: bytes("raw").default(new Uint8Array([1, 255])),
					whole: core.integer("whole").default(Number.POSITIVE_INFINITY),
					twice: core.integer("twice").generatedAlwaysAs(sql`"id" * 2`),
					...(postgres
						? {
								serial: pg.integer("serial").generatedByDefaultAsIdentity({
									name: "s",
									startWith: 5,
									cycle: true,
								}),
							}
						: {}),
				},
				(table: Any) => [
					core.primaryKey({ columns: [table.id, table.quoted] }),
					core.unique().on(table.quoted, table.id),
					core.check("positive", sql`${table.id} > 0`),
					core
						.foreignKey({
							columns: [table.quoted, table.nothing],
							foreignColumns: [parent.a, parent.b],
						})
						.onDelete("cascade")
						.onUpdate("restrict"),
					core.index().on(table.on, sql`lower(${table.quoted})`),
					core.uniqueIndex("some").on(table.whole).where(sql`${table.id} > 1`),
					...(postgres
						? [
								pg
									.index("ordered")
									.using("btree", table.id.desc().nullsLast())
									.with({ fillfactor: 70 }),
							]
						: []),
				],
			);
			const of = drizzleDialect();
			expect(createStatementsOf([child, parent], of)).toMatchSnapshot();
			expect(declaredIndexesOf(child, of)).toMatchSnapshot();
		});
	}
});
