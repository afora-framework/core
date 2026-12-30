import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { schemaLockOf } from "@afora/core/adapters";
import { aesGcmCipher } from "@afora/core/experimental";
import { getTableColumns } from "drizzle-orm";
import { customType, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate as migrateFiles } from "drizzle-orm/mysql2/migrator";
import { createPool, type Pool } from "mysql2/promise";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { mysqlDialect } from "./dialect/mysql";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* `migrate` over MySQL and MariaDB, where DDL commits by itself (#681). */

// biome-ignore lint/suspicious/noExplicitAny: entities and tables of many shapes
type Any = any;

class Author extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string({ max: 100 }) })),
	{ name: "Author" },
) {}

class Book extends entityOf(
	blueprintOf((ctx) => ({
		isbn: ctx.string({ max: 20 }),
		authorId: ctx.string({ max: 255 }),
	})),
	{ name: "Book", unique: ["isbn"] },
) {}

/** As the columns of `drizzleTableOf`, so that a foreign key can point to one. */
const binary = (name: string, length: number) =>
	customType<{ data: string }>({
		dataType: () =>
			`varchar(${length}) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`,
	})(name);

/** A table by hand: a foreign key, and no unique key of its own. */
const authors = drizzleTableOf(Author, { dialect: "mysql" });
const books = mysqlTable("book", {
	id: binary("id", 255).primaryKey(),
	createdAt: varchar("createdAt", { length: 40 }).notNull(),
	updatedAt: varchar("updatedAt", { length: 40 }),
	deletedAt: varchar("deletedAt", { length: 40 }),
	isbn: binary("isbn", 20).notNull(),
	authorId: binary("authorId", 255)
		.notNull()
		.references(() => (authors as Any).id),
});

const personOf = (
	shape: (ctx: Any) => Record<string, unknown>,
	unique: readonly string[],
): Any =>
	class extends entityOf(blueprintOf(shape as Any) as Any, {
		name: "Person",
		unique: unique as never,
	}) {};

const PersonV1 = personOf(
	(ctx) => ({
		email: ctx.string({ max: 100 }),
		name: ctx.string({ max: 100 }),
		nick: ctx.string({ max: 100 }),
		legacy: ctx.string({ max: 100 }),
	}),
	["nick"],
);
const PersonV2 = personOf(
	(ctx) => ({
		email: ctx.string({ max: 100 }),
		title: ctx.string({ max: 100 }).with({ renamedFrom: "name" }),
		nick: ctx.string({ max: 100 }),
		code: ctx.optionalOf(ctx.string({ max: 40 })),
		bio: ctx.optionalOf(ctx.string),
	}),
	["email", "code"],
);

const tableV1 = () =>
	drizzleTableOf(PersonV1, {
		dialect: "mysql",
		text: ["name", "legacy"],
		indexes: { byNick: { where: ["nick"], startsWith: "name" } },
	});
const tableV2 = () =>
	drizzleTableOf(PersonV2, {
		dialect: "mysql",
		text: ["title", "email"],
		indexes: { byNick: { where: ["nick"], startsWith: "title" } },
	});

interface Options {
	readonly tables: Record<string, Any>;
	readonly entities: Record<string, Any>;
	readonly provider?: Partial<DrizzleProviderOptions>;
}

const appOf = (pool: Pool, { tables, entities, provider }: Options): Any => {
	const built = drizzleProvider({
		db: drizzle(pool),
		tables,
		migrations: "apply",
		createTables: true,
		...provider,
	} as DrizzleProviderOptions);
	return applicationOf({
		name: "migrations",
		entities,
		repositories: Object.fromEntries(
			Object.entries(entities).map(([name, entity]) => [
				`${name}s`,
				repositoryOf({
					entity,
					provider: built,
					actions: ["create", "findMany"],
				} as Any),
			]),
		),
	} as Any);
};

const lockOf = (entities: Record<string, Any>) =>
	schemaLockOf(applicationOf({ name: "migrations", entities }).describe());

const shop = (pool: Pool, provider?: Options["provider"]) =>
	appOf(pool, {
		tables: { Author: authors, Book: books },
		entities: { Author, Book },
		...(provider ? { provider } : {}),
	});

const people = (pool: Pool, version: 1 | 2, provider?: Options["provider"]) =>
	appOf(pool, {
		tables: { Person: version === 1 ? tableV1() : tableV2() },
		entities: { Person: version === 1 ? PersonV1 : PersonV2 },
		...(provider ? { provider } : {}),
	});

const evolve = (pool: Pool, provider?: Options["provider"]) =>
	people(pool, 2, provider).migrate({
		mode: "apply",
		lock: lockOf({ Person: PersonV1 }),
		destructive: true,
		pageSize: 2,
	});

const rowsOf = async (
	pool: Pool,
	query: string,
): Promise<Record<string, unknown>[]> =>
	(await pool.query(query))[0] as Record<string, unknown>[];

/** What the database has, whatever the order it was made in. */
const schemaOf = async (pool: Pool) => {
	const columns = await rowsOf(
		pool,
		"select concat_ws(' ', table_name, column_name, column_type, is_nullable, coalesce(collation_name, '-'), coalesce(generation_expression, '')) as line from information_schema.columns where table_schema = database() and table_name <> 'afora_migrations' order by 1",
	);
	const indexes = await rowsOf(
		pool,
		"select concat_ws(' ', table_name, index_name, non_unique, seq_in_index, column_name) as line from information_schema.statistics where table_schema = database() and table_name <> 'afora_migrations' order by 1",
	);
	const keys = await rowsOf(
		pool,
		"select concat_ws(' ', table_name, constraint_name, column_name, referenced_table_name, referenced_column_name) as line from information_schema.key_column_usage where table_schema = database() and referenced_table_name is not null order by 1",
	);
	return [columns, indexes, keys].map((list) => list.map((row) => row.line));
};

const clear = async (pool: Pool) => {
	const tables = await rowsOf(
		pool,
		"select table_name as name from information_schema.tables where table_schema = database()",
	);
	const connection = await pool.getConnection();
	await connection.query("set foreign_key_checks = 0");
	for (const { name } of tables)
		await connection.query(`drop table \`${name}\``);
	await connection.query("set foreign_key_checks = 1");
	connection.release();
};

const ran = mysqlDialect.applyDdl;

/** Lets `count` statements of DDL run, and stops at the next one. */
const cutAfter = (count: number) => {
	const seen: string[] = [];
	Object.assign(mysqlDialect, {
		applyDdl: async (
			db: unknown,
			statements: readonly string[],
			running: (statement: string | undefined) => void,
		) => {
			for (const statement of statements) {
				running(statement);
				if (seen.length === count)
					throw Object.assign(new Error("the run was cut"), { code: "ER_CUT" });
				await ran(db, [statement], () => {});
				seen.push(statement);
			}
			running(undefined);
		},
	});
	return seen;
};
const uncut = () => Object.assign(mysqlDialect, { applyDdl: ran });

const failureOf = (work: Promise<unknown>): Promise<Any> =>
	work.then(
		() => undefined,
		(error: unknown) => error,
	);

const insertPeople = async (pool: Pool, count = 3) => {
	for (let index = 1; index <= count; index++)
		await pool.query(
			"insert into person (id, createdAt, email, name, nick, legacy) values (?, '2026-01-01', ?, ?, ?, 'x')",
			[`${index}`, `p${index}@a.co`, `Ána ${index}`, `nick${index}`],
		);
};

const seededPeople = async (pool: Pool) => {
	await clear(pool);
	await people(pool, 1).migrate({ mode: "apply" });
	await insertPeople(pool);
};

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`migrate on ${server}`, () => {
		let scratch: ScratchDatabase;
		let address: string;
		const pools: Pool[] = [];
		const another = (connectionLimit = 4) => {
			const pool = createPool({ uri: address, connectionLimit });
			pools.push(pool);
			return pool;
		};

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "migrate");
			const [row] = await rowsOf(scratch.pool, "select database() as name");
			const target = new URL(url as string);
			target.pathname = row?.name as string;
			address = target.href;
		});
		afterAll(async () => {
			uncut();
			for (const pool of pools) await pool.end();
			await scratch?.drop();
		});

		it("creates tables, then nothing to do (#681)", async () => {
			await clear(scratch.pool);
			// One connection: the lock and what runs under it are on the same one.
			await shop(another(1)).migrate({ mode: "apply" });
			const made = await schemaOf(scratch.pool);
			expect(made[1]).toContain("book book_isbn_unique 0 1 isbn");
			expect(made[2]).toHaveLength(1);
			const seen = cutAfter(Number.POSITIVE_INFINITY);
			try {
				await shop(scratch.pool).migrate({ mode: "apply" });
			} finally {
				uncut();
			}
			expect(seen).toEqual([]);
			expect(await schemaOf(scratch.pool)).toEqual(made);
		});

		it("adds, renames and drops (#681)", async () => {
			await seededPeople(scratch.pool);
			await evolve(scratch.pool);
			const [columns, indexes] = await schemaOf(scratch.pool);
			const named = (columns as string[])
				.filter((line) => line.startsWith("person "))
				.map((line) => line.split(" ")[1]);
			expect(named).toContain("title");
			expect(named).toContain("title_folded_pending");
			expect(named).toContain("code");
			expect(named).not.toContain("name");
			expect(named).not.toContain("legacy");
			expect(named).not.toContain("legacy_folded");
			expect(named).not.toContain("legacy_folded_pending");
			// The copy of the renamed key is renamed with it, none left behind.
			expect(named).toContain("title_folded");
			expect(named).not.toContain("name_folded");
			expect(named).not.toContain("name_folded_pending");
			expect((indexes as string[]).join()).not.toContain("name_folded");
			expect(indexes).toContain("person person_email_unique 0 1 email");
			expect(indexes).toContain("person person_code_unique 0 1 code");
			expect((indexes as string[]).join()).not.toContain("person_nick_unique");
			// The text of the rows stored is filled, in pages, with no RETURNING.
			expect(
				await rowsOf(
					scratch.pool,
					"select title, title_folded, email_folded, title_folded_pending as pending from person order by id",
				),
			).toEqual(
				[1, 2, 3].map((index) => ({
					title: `Ána ${index}`,
					title_folded: `ana ${index}`,
					email_folded: `p${index}@a.co`,
					pending: null,
				})),
			);
			const after = await schemaOf(scratch.pool);
			const seen = cutAfter(Number.POSITIVE_INFINITY);
			try {
				await evolve(scratch.pool);
			} finally {
				uncut();
			}
			expect(seen).toEqual([]);
			expect(await schemaOf(scratch.pool)).toEqual(after);
		});

		/** Cuts `work` after each of its statements, and runs it again. */
		const cutAtEachStep = async (
			before: () => Promise<void>,
			work: () => Promise<unknown>,
		) => {
			await before();
			const all = cutAfter(Number.POSITIVE_INFINITY);
			try {
				await work();
			} finally {
				uncut();
			}
			const wanted = await schemaOf(scratch.pool);
			expect(all.length).toBeGreaterThan(1);
			let said = 0;
			for (let step = 0; step < all.length; step++) {
				await before();
				const seen = cutAfter(step);
				let error: Any;
				try {
					error = await failureOf(work());
				} finally {
					uncut();
				}
				expect(seen).toHaveLength(step);
				// What it says it did.
				expect(error?.details?.statement).toBe(all[step]);
				// Those of the same entity, which `migrate` is called for at a time.
				const applied: string[] = error.details.applied ?? [];
				expect(applied).toEqual(all.slice(step - applied.length, step));
				said += applied.length;
				await work();
				expect({ step, schema: await schemaOf(scratch.pool) }).toEqual({
					step,
					schema: wanted,
				});
			}
			expect(said).toBeGreaterThan(0);
			return all;
		};

		it("says what ran before it tried again (#681)", async () => {
			await seededPeople(scratch.pool);
			const first: string[] = [];
			let again = false;
			Object.assign(mysqlDialect, {
				applyDdl: async (
					db: unknown,
					statements: readonly string[],
					running: (statement: string | undefined) => void,
				) => {
					for (const statement of statements) {
						running(statement);
						if (again)
							throw Object.assign(new Error("the run was cut"), {
								code: "ER_CUT",
							});
						// Another process adds the column first, so this one is refused.
						if (first.length > 0 && statement.includes("ADD COLUMN `code`")) {
							again = true;
							await ran(db, [statement], () => {});
						}
						await ran(db, [statement], () => {});
						first.push(statement);
					}
					running(undefined);
				},
			});
			let error: Any;
			try {
				// Nothing is dropped, so the table has more columns when it fails.
				error = await failureOf(
					people(scratch.pool, 2).migrate({
						mode: "apply",
						lock: lockOf({ Person: PersonV1 }),
					}),
				);
			} finally {
				uncut();
			}
			expect(again).toBe(true);
			expect(error?.details?.code).toBe("ER_CUT");
			expect(error.details.applied).toEqual(first);
		});

		it("goes on after stopping at each statement that creates (#681)", async () => {
			await cutAtEachStep(
				() => clear(scratch.pool),
				() => shop(scratch.pool).migrate({ mode: "apply" }),
			);
		});

		it("goes on after stopping at each statement that changes (#681)", async () => {
			const all = await cutAtEachStep(
				() => seededPeople(scratch.pool),
				() => evolve(scratch.pool),
			);
			// The unique keys are made before the old one is dropped.
			const at = (part: string) => all.findIndex((each) => each.includes(part));
			expect(at("CREATE UNIQUE INDEX")).toBeLessThan(
				at("DROP INDEX `person_nick_unique`"),
			);
			expect(
				await rowsOf(
					scratch.pool,
					"select title_folded from person order by id",
				),
			).toEqual([1, 2, 3].map((index) => ({ title_folded: `ana ${index}` })));
		});

		it("adds a missing foreign key on rerun (#681)", async () => {
			await clear(scratch.pool);
			await shop(scratch.pool).migrate({ mode: "apply" });
			const made = await schemaOf(scratch.pool);
			const [key] = await rowsOf(
				scratch.pool,
				"select constraint_name as name from information_schema.table_constraints where table_schema = database() and table_name = 'book' and constraint_type = 'FOREIGN KEY'",
			);
			await scratch.pool.query(
				`alter table book drop foreign key \`${key?.name}\``,
			);
			await shop(scratch.pool).migrate({ mode: "apply" });
			expect(await schemaOf(scratch.pool)).toEqual(made);
		});

		it("migrates once when two run at once (#681)", async () => {
			await seededPeople(scratch.pool);
			await Promise.all([evolve(another()), evolve(another())]);
			const [, indexes] = await schemaOf(scratch.pool);
			expect(indexes).toContain("person person_email_unique 0 1 email");
			await clear(scratch.pool);
			await Promise.all([
				shop(another()).migrate({ mode: "apply" }),
				shop(another()).migrate({ mode: "apply" }),
			]);
			expect((await schemaOf(scratch.pool))[2]).toHaveLength(1);
		});

		it("releases its lock when the process dies (#681)", async () => {
			await clear(scratch.pool);
			const holder = Bun.spawn(
				["bun", join(import.meta.dir, "../tests/mysql-holder.ts"), address],
				{ stdout: "pipe", stderr: "inherit" },
			);
			try {
				const reader = holder.stdout.getReader();
				let said = "";
				while (!said.includes("held")) {
					const { value, done } = await reader.read();
					if (done) throw new Error("the holder ended");
					said += new TextDecoder().decode(value);
				}
				const held = async () =>
					(
						await rowsOf(
							scratch.pool,
							"select is_used_lock(concat('afora_migrate_', md5(database()))) as by_whom",
						)
					)[0]?.by_whom;
				expect(await held()).not.toBeNull();
				holder.kill("SIGKILL");
				await holder.exited;
				for (let tries = 0; (await held()) !== null && tries < 100; tries++)
					await Bun.sleep(100);
				expect(await held()).toBeNull();
				await shop(scratch.pool).migrate({ mode: "apply" });
				expect((await schemaOf(scratch.pool))[2]).toHaveLength(1);
			} finally {
				holder.kill("SIGKILL");
			}
		});

		it("says which statement failed, and leaves no unique key off (#681)", async () => {
			await seededPeople(scratch.pool);
			await scratch.pool.query("update person set email = 'same@a.co'");
			const error = await failureOf(evolve(scratch.pool));
			expect(error.details, String(error)).toHaveProperty("statement");
			expect(error.details.statement).toContain("person_email_unique");
			expect(error.details.applied.length).toBeGreaterThan(0);
			const [, indexes] = await schemaOf(scratch.pool);
			expect(indexes).toContain("person person_nick_unique 0 1 nick");
			await scratch.pool.query("update person set email = concat(id, '@a.co')");
			await evolve(scratch.pool);
			expect((await schemaOf(scratch.pool))[1]).toContain(
				"person person_email_unique 0 1 email",
			);
		});

		it("refuses to drop a column a unique key of your own goes over (#681)", async () => {
			await seededPeople(scratch.pool);
			await scratch.pool.query(
				"create unique index mine on person (legacy, email)",
			);
			const before = await schemaOf(scratch.pool);
			const error = await failureOf(evolve(scratch.pool));
			expect(error.details.reason).toContain('"mine"');
			expect(await schemaOf(scratch.pool)).toEqual(before);
		});

		it("writes a file drizzle applies (#681)", async () => {
			await clear(scratch.pool);
			const folder = await mkdtemp(join(tmpdir(), "afora-mysql-"));
			try {
				const file = join(folder, "0000_afora.sql");
				await shop(scratch.pool, { migrations: { file } }).migrate({
					mode: "apply",
				});
				expect(await rowsOf(scratch.pool, "show tables")).toEqual([]);
				expect(await readFile(file, "utf8")).toContain(
					"UNIQUE KEY `book_isbn_unique` (`isbn`)",
				);
				await mkdir(join(folder, "meta"));
				await writeFile(
					join(folder, "meta/_journal.json"),
					JSON.stringify({
						version: "7",
						dialect: "mysql",
						entries: [
							{
								idx: 0,
								version: "5",
								when: 1,
								tag: "0000_afora",
								breakpoints: true,
							},
						],
					}),
				);
				await migrateFiles(drizzle(scratch.pool), { migrationsFolder: folder });
				await scratch.pool.query("drop table __drizzle_migrations");
				const applied = await schemaOf(scratch.pool);
				await clear(scratch.pool);
				await shop(scratch.pool).migrate({ mode: "apply" });
				await scratch.pool.query("drop table if exists afora_migrations");
				expect(await schemaOf(scratch.pool)).toEqual(applied);
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		});

		it("drops the folded copy of a renamed key that is no text now (#681)", async () => {
			await seededPeople(scratch.pool);
			const app = appOf(scratch.pool, {
				tables: {
					Person: drizzleTableOf(PersonV2, {
						dialect: "mysql",
						text: ["email"],
					}),
				},
				entities: { Person: PersonV2 },
			});
			await app.migrate({
				mode: "apply",
				lock: lockOf({ Person: PersonV1 }),
				destructive: true,
			});
			const [columns] = await schemaOf(scratch.pool);
			const named = (columns as string[]).join();
			expect(named).not.toContain("name_folded");
			expect(named).not.toContain("title_folded");
			expect(
				await rowsOf(scratch.pool, "select title from person order by id"),
			).toEqual([1, 2, 3].map((index) => ({ title: `Ána ${index}` })));
		});

		it("refuses a unique key over a column that is longtext, and says what to do (#681)", async () => {
			await clear(scratch.pool);
			const note = (unique: readonly string[], max?: number): Any =>
				class extends entityOf(
					blueprintOf((ctx) => ({
						bio: max === undefined ? ctx.string : ctx.string({ max }),
					})),
					{ name: "Note", unique: unique as never },
				) {};
			const [Before, After] = [note([]), note(["bio"])];
			const appWith = (entity: Any) =>
				appOf(scratch.pool, {
					tables: { Note: drizzleTableOf(entity, { dialect: "mysql" }) },
					entities: { Note: entity },
				});
			await appWith(Before).migrate({ mode: "apply" });
			const insert = (id: string, bio: string) =>
				scratch.pool.query(
					"insert into note (id, createdAt, bio) values (?, '2026-01-01', ?)",
					[id, bio],
				);
			await insert("1", "a".repeat(300));
			const before = await schemaOf(scratch.pool);
			const evolved = () =>
				appWith(After).migrate({
					mode: "apply",
					lock: lockOf({ Note: Before }),
				});
			const error = await failureOf(evolved());
			expect(error?.details?.reason, String(error)).toContain("longtext");
			expect(await schemaOf(scratch.pool)).toEqual(before);
			const statement = /ALTER TABLE .*?;/.exec(error.details.reason)?.[0];
			expect(statement).toContain("MODIFY `bio` varchar(255)");
			// A value too long for the column stops the change.
			await expect(scratch.pool.query(statement as string)).rejects.toThrow();
			expect(await schemaOf(scratch.pool)).toEqual(before);
			await scratch.pool.query("update note set bio = 'a'");
			await scratch.pool.query(statement as string);
			await evolved();
			await insert("2", "A");
			await insert("3", "a ");
			await expect(insert("4", "a")).rejects.toThrow();
		});

		it("empties the folded copy of a key that is encrypted now (#681)", async () => {
			await clear(scratch.pool);
			const build = (encrypted: boolean) => {
				class Patient extends entityOf(
					blueprintOf((ctx) => ({ name: ctx.string, notes: ctx.string })),
					{
						name: "Patient",
						...(encrypted
							? { encrypted: ["notes"], acceptPlain: ["notes"] }
							: {}),
					} as Any,
				) {}
				const options = encrypted ? {} : { text: ["notes"] };
				const provider = drizzleProvider({
					db: drizzle(scratch.pool),
					tables: {
						Patient: drizzleTableOf(Patient, {
							dialect: "mysql",
							...options,
						} as Any),
					},
					migrations: "apply",
					createTables: true,
				});
				return applicationOf({
					name: "clinic",
					runtime: {
						cipher: aesGcmCipher({
							keys: { a: btoa("k".repeat(32)) },
							current: "a",
						}),
					},
					entities: { Patient },
					repositories: {
						Patients: repositoryOf({
							entity: Patient,
							provider,
							actions: ["create", "findMany"],
							...options,
						} as Any),
					},
				} as Any) as Any;
			};
			const before = build(false);
			await before.migrate({ mode: "apply" });
			await before.repositories.Patients.create({
				name: "Ann",
				notes: "Canary notes",
			});
			const stored = async () =>
				JSON.stringify(
					await rowsOf(scratch.pool, "select * from patient"),
				).toLowerCase();
			expect(await stored()).toContain("canary notes");
			await build(true).migrate({ mode: "apply" });
			expect(await stored()).not.toContain("canary");
			expect(
				Object.keys(
					(await rowsOf(scratch.pool, "select * from patient"))[0] ?? {},
				),
			).toContain("notes_folded");
		});

		it("keeps a journal of the plans applied (#681)", async () => {
			await seededPeople(scratch.pool);
			await evolve(scratch.pool);
			await evolve(scratch.pool);
			const rows = await rowsOf(
				scratch.pool,
				"select entity, position, length(checksum) as length from afora_migrations order by position",
			);
			expect(rows.at(-1)).toEqual({
				entity: "Person",
				position: rows.length,
				length: 64,
			});
			const report = await people(scratch.pool, 2).migrate({
				mode: "apply",
				lock: lockOf({ Person: PersonV1 }),
				destructive: true,
			});
			expect(report.entities.Person?.alreadyApplied).toBe(true);
			expect(Object.keys(getTableColumns(tableV2() as Any))).toContain("bio");
		});
	});
}

/*
 * What the README gives for a key with a copy of its text renamed by a
 * migration of drizzle-kit: MySQL renames no column a generated one reads.
 */
const RENAME_BY_HAND = [
	// Added at the top of the migration.
	"DROP INDEX `note_title_folded_pending` ON `note`",
	"ALTER TABLE `note` DROP COLUMN `title_folded_pending`",
	// What drizzle-kit writes, without the pending column of the old name.
	"ALTER TABLE `note` RENAME COLUMN `title` TO `subject`",
	"ALTER TABLE `note` RENAME COLUMN `title_folded` TO `subject_folded`",
	"ALTER TABLE `note` ADD `subject_folded_pending` tinyint GENERATED ALWAYS AS (case when `subject_folded` is null and `subject` is not null then 1 end) VIRTUAL",
	"CREATE INDEX `note_subject_folded_pending` ON `note` (`subject_folded_pending`)",
];

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`a rename by hand on ${server}`, () => {
		let scratch: ScratchDatabase;
		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "rename");
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		it("keeps the values and the copy of their text (#681)", async () => {
			await scratch.pool.query(
				"CREATE TABLE `note` (`id` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin PRIMARY KEY NOT NULL, `title` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, `title_folded` varchar(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, `title_folded_pending` tinyint GENERATED ALWAYS AS (case when `title_folded` is null and `title` is not null then 1 end) VIRTUAL, KEY `note_by_title` (`title_folded`), KEY `note_title_folded_pending` (`title_folded_pending`))",
			);
			await scratch.pool.query(
				"insert into note (id, title, title_folded) values ('1', 'Ável', 'avel'), ('2', 'Bee', null)",
			);
			for (const statement of RENAME_BY_HAND)
				await scratch.pool.query(statement);
			const [rows] = await scratch.pool.query(
				"select subject, subject_folded, subject_folded_pending as pending from note order by id",
			);
			expect(rows as unknown).toEqual([
				{ subject: "Ável", subject_folded: "avel", pending: null },
				{ subject: "Bee", subject_folded: null, pending: 1 },
			]);
		});
	});
}
