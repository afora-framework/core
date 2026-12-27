import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite";
import { sqliteTable, text as textColumn } from "drizzle-orm/sqlite-core";
import { drizzleProvider, drizzleTableOf } from "./index";

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;
const SECRET = "canary";
const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});

/** A database, and all it holds outside its schema, as text. */
interface Store {
	readonly dialect: "sqlite" | "postgres";
	readonly db: unknown;
	dump(): Promise<string>;
	objects(): Promise<string>;
}
const sqlite = (): Store & { readonly client: Database } => {
	const client = new Database(":memory:");
	const all = (query: string) =>
		client.query(query).all() as Record<string, unknown>[];
	return {
		client,
		dialect: "sqlite",
		db: drizzle({ client }),
		dump: async () =>
			all("select name from sqlite_master where type = 'table'")
				.map(({ name }) =>
					all(`select * from "${name}"`)
						.flatMap((row) => Object.values(row))
						.map((value) =>
							value instanceof Uint8Array
								? new TextDecoder().decode(value)
								: String(value),
						)
						.join("\n"),
				)
				.join("\n")
				.toLowerCase(),
		objects: async () => JSON.stringify(all("select name from sqlite_master")),
	};
};
const postgres = (): Store => {
	const client = new PGlite();
	const all = async (query: string) =>
		JSON.stringify((await client.query(query)).rows);
	return {
		dialect: "postgres",
		db: drizzlePostgres({ client }),
		dump: async () => (await all('select * from "patient"')).toLowerCase(),
		objects: () => all("select indexname from pg_indexes"),
	};
};

const build = (
	{ dialect, db }: Store,
	searched: readonly string[],
	encrypted: boolean,
	{
		migrations = "apply",
		words = true,
	}: { migrations?: "apply" | undefined; words?: boolean } = {},
	table?: unknown,
): Any => {
	class Patient extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, notes: ctx.string })),
		{
			name: "Patient",
			change: ["notes"],
			...(encrypted ? { encrypted: ["notes"], acceptPlain: ["notes"] } : {}),
		},
	) {}
	const options: Any =
		searched.length === 0
			? {}
			: {
					text: searched,
					...(words
						? { indexes: { words: { where: [], search: searched } } }
						: {}),
				};
	const Patients = (repositoryOf as Any)({
		entity: Patient,
		actions: ["create", "findMany", "findById", "patch"],
		...options,
	});
	return applicationOf({
		name: "clinic",
		runtime: { cipher },
		entities: { Patient },
		repositories: { Patients },
		provider: drizzleProvider({
			db,
			tables: {
				Patient:
					table ?? (drizzleTableOf as Any)(Patient, { dialect, ...options }),
			},
			createTables: migrations === "apply",
			migrations,
		} as Any),
	});
};

for (const [name, open] of [
	["SQLite", sqlite],
	["PGlite", postgres],
] as const) {
	describe(`SEC-130: a key that was searched and is encrypted, on ${name}`, () => {
		for (const [what, searched] of [
			["the last one searched", []],
			["another key still searched", ["name"]],
		] as const) {
			test(`leaves no text of it in the table: ${what} (SEC-130)`, async () => {
				const store = open();
				const before = build(store, ["name", "notes"], false);
				await before.migrate({ mode: "apply" });
				const { id } = await before.repositories.Patients.create({
					name: "Ana",
					notes: `The ${SECRET.toUpperCase()} one`,
				});
				expect(await store.dump()).toContain(SECRET);
				const app = build(store, searched, true);
				expect(
					(await app.migrate({ mode: "check" })).entities.Patient,
				).toMatchObject({ scanned: 1, upToDate: 0, upgraded: 1 });
				expect(
					(await app.migrate({ mode: "apply" })).entities.Patient,
				).toMatchObject({ upgraded: 1, invalid: [] });
				expect(await store.dump()).not.toContain(SECRET);
				expect(
					(await app.migrate({ mode: "check" })).entities.Patient,
				).toMatchObject({ upToDate: 1, upgraded: 0 });
				expect((await store.objects()).includes("patient_search_")).toBe(
					searched.length > 0,
				);
				expect((await app.repositories.Patients.findById(id))?.notes).toBe(
					"The CANARY one",
				);
			});
		}

		test("is told by the check of a table migrated by hand, encrypted already (SEC-130)", async () => {
			const store = open();
			const before = build(store, ["notes"], false, { words: false });
			await before.migrate({ mode: "apply" });
			const { id } = await before.repositories.Patients.create({
				name: "Ana",
				notes: SECRET,
			});
			const app = build(store, [], true, { migrations: undefined });
			// Each write encrypts, and leaves the text that was kept.
			await app.repositories.Patients.patch(id, { notes: SECRET });
			expect(await store.dump()).toContain(SECRET);
			expect(
				(await app.migrate({ mode: "check" })).entities.Patient,
			).toMatchObject({ upToDate: 0, upgraded: 1 });
			await app.migrate({ mode: "apply" });
			expect(await store.dump()).not.toContain(SECRET);
			expect(
				(await app.migrate({ mode: "check" })).entities.Patient,
			).toMatchObject({ upToDate: 1 });
		});
	});
}

test("a column of the entity is never taken for a copy (SEC-130)", async () => {
	const { client, db } = sqlite();
	class Note extends entityOf(
		blueprintOf((ctx) => ({ body: ctx.string, body_folded: ctx.string })),
		{ name: "Note", encrypted: ["body"] },
	) {}
	const columns = [
		"createdAt",
		"updatedAt",
		"deletedAt",
		"body",
		"body_folded",
	];
	client.run(
		`create table note (id text primary key, ${columns.map((each) => `"${each}" text`).join(", ")})`,
	);
	const app = applicationOf({
		name: "notes",
		runtime: { cipher },
		entities: { Note },
		repositories: {
			Notes: repositoryOf({ entity: Note, actions: ["create", "findById"] }),
		},
		provider: drizzleProvider({
			db: db as never,
			tables: {
				Note: sqliteTable("note", {
					id: textColumn("id").primaryKey(),
					...Object.fromEntries(
						columns.map((each) => [each, textColumn(each)]),
					),
				}),
			},
		}),
	});
	const { id } = await app.repositories.Notes.create({
		body: "x",
		body_folded: "in half",
	});
	await app.migrate({ mode: "apply" });
	expect((await app.repositories.Notes.findById(id))?.body_folded).toBe(
		"in half",
	);
});
