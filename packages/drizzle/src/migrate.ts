import { EntitySettings, InvalidRepositoryDeclaration } from "@afora/core";
import {
	ENTITY_IDENTITY_KEYS,
	type RepositoryContext,
} from "@afora/core/adapters";
import {
	type Column,
	getTableColumns,
	getTableName,
	type SQL,
	sql,
} from "drizzle-orm";
import {
	columnNameOf,
	createStatementsOf,
	type DdlDialect,
	declaredIndexesOf,
	defaultOf,
	indexStatementsOf,
	isPostgresTable,
	labelOf,
	quote,
	referencedTablesOf,
	schemaOf,
	type TableIndex,
} from "./create-table";
import { driverFailure, shielded } from "./driver-error";
import {
	type CopyColumn,
	copyColumnsOf,
	foldedColumnsOf,
	type KeptColumn,
	keptColumnsOf,
} from "./folded";
import { distinctUniqueNameOf, storedNameOf, uniqueNameOf } from "./names";
import {
	type DrizzleProviderOptions,
	type DrizzleTable,
	entityNameOf,
	mappingOf,
	type Settings,
	tableOf,
	versionPropertyOf,
} from "./provider";
import { searchOfTable, textOfTable } from "./scope-registry";
import {
	drizzleSequencesTable,
	SEQUENCES_TABLE,
	sequencesDdlOf,
} from "./sequences";
import type { Turn } from "./turns";
import {
	dropSearchOf,
	isSearchName,
	searchObjectsOf,
	searchStatementsOf,
} from "./words";

/**
 * The part of a `SchemaPlan` of `@afora/core` the provider reads, written out
 * so the package keeps building against versions of the core without it.
 */
interface MigrationPlan {
	readonly entity: string;
	readonly changes: readonly {
		readonly key?: string;
		readonly change: string;
		readonly from?: string;
	}[];
	readonly destructive: boolean;
}

/**
 * What `migrate` gives `app.migrate`: `{ deferred: true }` when the DDL was
 * not run on the database (written to a file), so the backfill waits for it,
 * and the `notes` on what a plan asked for and was not done.
 * Written out like `MigrationPlan`, for versions of the core without it.
 */
type MigrationResult =
	| undefined
	| { readonly deferred?: true; readonly notes?: readonly string[] };

/**
 * A plan `app.migrate` applied, as the journal keeps it: the
 * `MigrationJournalEntry` of `@afora/core`, written out like `MigrationPlan`.
 */
interface MigrationJournalEntry {
	readonly entity: string;
	readonly plan: MigrationPlan;
	readonly checksum: string;
	readonly appliedAt: string;
}

/** The journal of a provider with `migrations: "apply"`. */
export interface MigrationJournal {
	applied(
		entity: string,
		checksum: string,
		context?: RepositoryContext,
	): Promise<boolean>;
	record(entry: MigrationJournalEntry): Promise<void>;
}

/** What the table keeps of a text, as the names of its columns and indexes end. */
const KEPT = ["folded", "words"] as const;

/** The name of the index of `table` over the rows whose text is still to be kept. */
export const pendingNameOf = (
	table: string,
	key: string,
	what: (typeof KEPT)[number],
): string => `${table}_${snakeCaseOf(key)}_${what}_pending`;

/** Whether `index` is that of the words of a key of `table`. */
const isPendingWords = (index: string, table: string): boolean =>
	index.startsWith(`${table}_`) && index.endsWith("_words_pending");

/** The DDL of a plan, and notes on what it leaves to a migration of your own. */
interface Migration {
	readonly statements: readonly string[];
	readonly notes: readonly string[];
	/** What the plan asked for and was not done, for the report of `app.migrate`. */
	readonly undone: readonly string[];
	/** The names of the indexes created. */
	readonly created: readonly string[];
}

/** The input of `migrationOf`: one table as declared and as the database has it. */
interface MigrationInput {
	readonly table: string;
	readonly postgres: boolean;
	readonly dialect: DdlDialect;
	/** The columns of the Drizzle table, by key. */
	readonly columns: Readonly<Record<string, Column>>;
	/** The indexes the table has. */
	readonly indexes: readonly TableIndex[];
	/** The names in use in the database and in the file, of any table. */
	readonly taken: ReadonlySet<string>;
	/** The unique keys of the entity. */
	readonly unique: readonly string[];
	/** The keys of its blueprint, those the lock records. */
	readonly fields?: ReadonlySet<string>;
	/** The keys the entity says it got after tables could have been made for it. */
	readonly addedKeys?: readonly string[] | undefined;
	/** The SQL names of the columns the table has in the database. */
	readonly existing: readonly string[];
	readonly plan: MigrationPlan;
	/** The key of the scope of the repository, whose column makes each unique key unique within a tenant. */
	readonly scope?: string;
	/** Whether the DDL goes to a file (notes) rather than the database (errors). */
	readonly file: boolean;
	/** The key of the Drizzle table holding the schema version, when `context.schema` is set. */
	readonly schemaVersion?: { readonly column?: string; readonly name: string };
}

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: { reason },
	});
}

const isLowerOrDigit = (char: string): boolean =>
	(char >= "a" && char <= "z") || (char >= "0" && char <= "9");
const isUpper = (char: string): boolean => char >= "A" && char <= "Z";

/**
 * `key` in snake_case, as Drizzle's `casing: "snake_case"` names its column.
 * The words are those of `/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g`, found in
 * one pass so the time stays linear in the length of the key.
 */
export function snakeCaseOf(key: string): string {
	const words: string[] = [];
	const end = key.length;
	let start = 0;
	while (start < end) {
		const char = key.charAt(start);
		let next = start + 1;
		if (isLowerOrDigit(char)) {
			while (next < end && isLowerOrDigit(key.charAt(next))) next++;
		} else if (isUpper(char)) {
			while (next < end && isUpper(key.charAt(next))) next++;
			const lower = key.charAt(next);
			if (next < end && lower >= "a" && lower <= "z") {
				if (next - start > 1) next--;
				else while (next < end && isLowerOrDigit(key.charAt(next))) next++;
			}
		} else {
			start = next;
			continue;
		}
		words.push(key.slice(start, next).toLowerCase());
		start = next;
	}
	return words.join("_");
}

/**
 * The definition of an added column: its SQL type, nullable unless it is
 * `notNull` with a `default` that fills the rows already stored.
 */
function definitionOf(input: MigrationInput, column: Column): string {
	const type = column.getSQLType();
	if (!isFilled(column)) return type;
	const fill = defaultOf(input.table, column, input.dialect, input.postgres);
	return column.notNull
		? `${type} NOT NULL DEFAULT ${fill}`
		: `${type} DEFAULT ${fill}`;
}

/** Whether the database fills an added column in the rows already stored. */
const isFilled = (column: Column): boolean =>
	column.default !== undefined && column.default !== null;

/** A repository of the application, by what its table needs of it. */
type Related = Pick<RepositoryContext, "entity" | "name" | "unique" | "scope">;

/** The SQL name of each column of a Drizzle table, by key. */
const columnNamesOf = (
	columns: Readonly<Record<string, Column>>,
	dialect: DdlDialect,
	postgres: boolean,
): Map<string, string> =>
	new Map(
		Object.entries(columns).map(([key, column]) => [
			key,
			storedNameOf(columnNameOf(column, dialect), postgres),
		]),
	);

/** The columns that make `key` unique: within the tenant, but for the id. */
function uniqueColumnsOf(
	key: string,
	scope: string | undefined,
	names: ReadonlyMap<string, string>,
): string[] {
	const name = names.get(key) ?? key;
	return scope === undefined || key === scope || key === "id"
		? [name]
		: [names.get(scope) ?? scope, name];
}

/** A name as the database compares it: SQLite regardless of the case. */
export const foldOf = (name: string, postgres: boolean): string =>
	postgres ? storedNameOf(name, postgres) : name.toLowerCase();

/** The unique indexes of a table while a plan changes it. */
interface UniqueKeys {
	/** The statement for a unique index on `columns`, unless there is one. */
	add(columns: readonly string[]): string[];
	/** The statements that drop those on `columns`, by the names given here. */
	drop(columns: readonly string[]): string[];
	rename(from: string, to: string): void;
	readonly created: readonly string[];
	/** Those on the columns dropped that are not of the key. */
	readonly kept: readonly string[];
}

/**
 * The unique indexes of the table of `input`, told apart by the columns they
 * are on. The name alone does not: two tables may give the same one
 * (`user` + `account_email`, `user_account` + `email`), and Postgres keeps its
 * first 63 bytes only. One that is partial or on an expression makes no key
 * unique: it is of the developer, never counted and never dropped.
 */
function uniqueKeysOf(
	input: Pick<MigrationInput, "table" | "postgres" | "indexes" | "taken">,
): UniqueKeys {
	const { postgres } = input;
	const table = quote(input.table);
	const fold = (name: string) => foldOf(name, postgres);
	const taken = new Set([...input.taken].map(fold));
	let indexes = input.indexes.filter((index) => index.unique);
	const created: string[] = [];
	const kept: string[] = [];
	const isOn = (index: TableIndex, columns: readonly string[]) =>
		index.columns.length === columns.length &&
		columns.every((column) =>
			index.columns.some(
				(each) => each !== null && fold(each) === fold(column),
			),
		);
	return {
		created,
		kept,
		add(columns) {
			const usual = uniqueNameOf(input.table, columns);
			if (indexes.some((index) => !index.partial && isOn(index, columns)))
				return [];
			const name = [usual, distinctUniqueNameOf(input.table, columns)].find(
				(each) => !taken.has(fold(each)),
			);
			if (name === undefined)
				return invalid(
					`The unique index of "${columns.join('", "')}" of the table "${input.table}" needs a name, and another one has "${usual}": create it with a migration of your own.`,
				);
			taken.add(fold(name));
			created.push(name);
			indexes.push({
				name,
				unique: true,
				partial: false,
				columns,
				kind: "index",
			});
			return [
				`CREATE UNIQUE INDEX IF NOT EXISTS ${quote(name)} ON ${table} (${columns.map(quote).join(", ")});`,
			];
		},
		drop(columns) {
			const usual = fold(uniqueNameOf(input.table, columns));
			const statements: string[] = [];
			indexes = indexes.filter((index) => {
				const named = fold(index.name) === usual;
				if (!isOn(index, columns) || index.kind === "primary") return true;
				if (
					index.partial ||
					index.kind === "inline" ||
					(!named && !fold(index.name).endsWith("_unique"))
				) {
					kept.push(index.name);
					return true;
				}
				statements.push(
					index.kind === "constraint"
						? `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${quote(index.name)};`
						: `DROP INDEX IF EXISTS ${quote(index.name)};`,
				);
				return false;
			});
			return statements;
		},
		rename(from, to) {
			indexes = indexes.map((index) => ({
				...index,
				columns: index.columns.map((column) =>
					column !== null && fold(column) === fold(from) ? to : column,
				),
			}));
		},
	};
}

/** What an entity of afora names the optional keys it got later by. */
const ADDED_KEYS = Symbol.for("afora.addedKeys");

/**
 * The DDL of the structural changes of `plan` on one table, against the
 * columns it has: an added key is an `ADD COLUMN` of its Drizzle column, a
 * renamed one a `RENAME COLUMN` from its previous key, a removed one a
 * `DROP COLUMN` only when `plan.destructive`, a new unique key a unique index
 * (and a removed one drops it, as an index or, on Postgres, a constraint),
 * and the schema version gets its column. A column has the name the database
 * gives it (`casing`); that of a key the Drizzle table no longer has is found
 * by the key as it is, with the casing or in snake_case, and never is one
 * another key uses; a column is dropped only when it is named as the key, since
 * any other may be something else. When the table has none of a renamed key, the
 * new column is added empty with a note in a file, and the migration is refused when
 * applied, since the values would be lost. What is applied already is
 * skipped, so it can run again. Nested keys live in JSON columns and other
 * changes (types, constraints) in the data: the upgrade on read and the
 * backfill handle them.
 *
 * A column the table lacks that no change adds is refused, not guessed: there
 * is no lock, or it is not that of the shape the table has. Those of
 * `addedKeys` are added with or without one.
 */
function migrationOf(input: MigrationInput): Migration {
	const { columns, dialect, plan, postgres, scope } = input;
	const table = quote(input.table);
	const fold = (name: string) => foldOf(name, postgres);
	/** The columns of the table: their names in it, by the name as compared. */
	const existing = new Map(input.existing.map((name) => [fold(name), name]));
	const statements: string[] = [];
	const notes: string[] = [];
	const undone: string[] = [];
	const uniques = uniqueKeysOf(input);
	const skip = (change: string) =>
		notes.push(
			`${change} is left to the upgrade on read and the backfill, or a migration of your own.`,
		);
	const leave = (note: string) => {
		notes.push(note);
		undone.push(note);
	};
	const names = columnNamesOf(columns, dialect, postgres);
	const inUse = new Set([...names.values()].map(fold));
	/** The names the column of a key no longer in the Drizzle table may have. */
	const formerNamesOf = (key: string): string[] => {
		const cased = dialect.casing?.convert?.(key) ?? key;
		return [
			...new Set(
				[cased, key, snakeCaseOf(key)].map((name) =>
					storedNameOf(name, postgres),
				),
			),
		];
	};
	/** The column such a key left in the table, unless another key uses it. */
	const formerOf = (key: string): string | undefined => {
		const found = formerNamesOf(key)
			.map(fold)
			.find((name) => existing.has(name) && !inUse.has(name));
		return found === undefined ? undefined : existing.get(found);
	};
	/** Drops its unique index alone and, in a scoped repository, within the tenant. */
	const dropUnique = (key: string, name: string) => {
		statements.push(...uniques.drop([name]));
		const within = uniqueColumnsOf(key, scope, names);
		if (within.length > 1) statements.push(...uniques.drop(within));
	};
	/** The unique keys to add, after the changes that may add their columns. */
	const added = new Set<string>();
	const add = (key: string) => {
		const column = columns[key];
		const name = names.get(key);
		if (column === undefined || name === undefined) {
			return invalid(
				`"${key}" was added to ${plan.entity}, but its Drizzle table has no column for it: declare the column first.`,
			);
		}
		if (existing.has(fold(name))) return;
		statements.push(
			`ALTER TABLE ${table} ADD COLUMN ${quote(name)} ${definitionOf(input, column)};`,
		);
		existing.set(fold(name), name);
	};
	for (const change of plan.changes) {
		const { key } = change;
		if (key === undefined || key.includes(".")) {
			if (change.change !== "metadata")
				skip(`${change.change}${key ? ` of "${key}"` : ""}`);
			continue;
		}
		switch (change.change) {
			case "added-required":
			case "added-optional":
				add(key);
				if (!input.unique.includes(key)) break;
				if (isFilled(columns[key] as Column))
					leave(
						`"${key}" is a new unique key whose column has a default, the same for every row stored: give the rows values of their own and add its unique index with a migration of your own.`,
					);
				else added.add(key);
				break;
			case "renamed": {
				const from = change.from;
				const to = names.get(key) ?? key;
				if (from === undefined) {
					skip(`renamed "${key}"`);
					break;
				}
				if (existing.has(fold(to))) break;
				const source = formerOf(from);
				if (source !== undefined) {
					statements.push(
						`ALTER TABLE ${table} RENAME COLUMN ${quote(source)} TO ${quote(to)};`,
					);
					existing.delete(fold(source));
					existing.set(fold(to), to);
					uniques.rename(source, to);
					break;
				}
				const missing = formerNamesOf(from)
					.map((name) => `"${name}"`)
					.join(" or ");
				if (!input.file) {
					invalid(
						`"${key}" of ${plan.entity} was renamed from "${from}", but the table "${input.table}" has no column ${missing} to rename: rename it with a migration of your own, or use migrations: { file } to add "${to}" empty.`,
					);
				}
				notes.push(
					`renamed "${key}" from "${from}": the table has no column ${missing}, so "${to}" is added empty; move the values with a migration of your own.`,
				);
				add(key);
				break;
			}
			case "removed": {
				if (!plan.destructive) {
					skip(`removed "${key}" (destructive)`);
					break;
				}
				const name = storedNameOf(key, postgres);
				if (inUse.has(fold(name))) {
					leave(
						`removed "${key}": the column "${name}" of the table "${input.table}" is kept, since another key uses it.`,
					);
					break;
				}
				const stored = existing.get(fold(name));
				if (stored !== undefined) {
					// SQLite drops no column an index is on; Postgres drops both.
					if (!postgres) dropUnique(key, name);
					// What is kept of its text goes with it: the index of the rows
					// still to be filled tells it from a column of the application.
					const kept = KEPT.flatMap((what) => {
						const pending = fold(pendingNameOf(input.table, key, what));
						const column = existing.get(fold(`${stored}_${what}`));
						return column !== undefined &&
							!inUse.has(fold(column)) &&
							input.indexes.some((index) => fold(index.name) === pending)
							? [{ pending, column }]
							: [];
					});
					const gone = [stored, ...kept.map(({ column }) => column)];
					if (!postgres) {
						const over = input.indexes.filter(
							(index) =>
								index.kind === "index" &&
								!index.unique &&
								index.columns.some((each) => each && gone.includes(each)),
						);
						for (const index of new Set([
							...kept.map(({ pending }) => pending),
							...over.map((each) => each.name),
						]))
							statements.push(`DROP INDEX IF EXISTS ${quote(index)};`);
					}
					for (const column of gone) {
						statements.push(
							`ALTER TABLE ${table} DROP COLUMN ${quote(column)};`,
						);
						existing.delete(fold(column));
					}
					break;
				}
				// A guess could drop the values of another column.
				const near = formerOf(key);
				leave(
					`removed "${key}": the table "${input.table}" has no column "${name}", so none is dropped${near === undefined ? "" : ` ("${near}" may be its column)`}. If its column has another SQL name, drop it with a migration of your own.`,
				);
				break;
			}
			case "unique-added":
				added.add(key);
				break;
			case "unique-removed": {
				const name = names.get(key) ?? key;
				const still = input.unique.map((each) => fold(names.get(each) ?? each));
				if (!still.includes(fold(name))) dropUnique(key, name);
				break;
			}
			case "metadata":
			case "made-optional":
			case "loosened":
				break;
			default:
				skip(`${change.change} of "${key}"`);
		}
	}
	for (const key of added) {
		const on = uniqueColumnsOf(key, scope, names);
		if (on.length > 1 && !existing.has(fold(on[0] as string))) {
			invalid(
				`${plan.entity} is scoped by "${scope}", but its table has no column "${on[0]}": add it (and fill it) before the unique index of "${key}", see the README.`,
			);
		}
		// SQLite reads an unknown column as a text: one row would fill the index.
		if (!existing.has(fold(on.at(-1) as string)))
			invalid(
				`"${key}" is a unique key of ${plan.entity}, but the table "${input.table}" has no column "${on.at(-1)}": add it before its unique index.`,
			);
		statements.push(...uniques.add(on));
	}
	for (const name of uniques.kept)
		leave(
			`the unique index "${name}" of the table "${input.table}" is kept, as it is partial, has a name of your own or was made by SQLite with the table: drop it with a migration of your own.`,
		);
	const version = input.schemaVersion;
	if (version !== undefined) {
		if (version.column === undefined) {
			invalid(
				`${plan.entity} has a schema version, but its Drizzle table has no "${version.name}" column to hold it: declare one (an integer).`,
			);
		}
		add(version.column);
	}
	// Those of an entity of afora, which no application has a lock to add.
	for (const key of input.addedKeys ?? []) {
		const column = columns[key];
		if (column !== undefined && !column.notNull) add(key);
	}
	const lacking = [...names].filter(([, name]) => !existing.has(fold(name)));
	const named = (missing: typeof lacking) =>
		missing.map(([, name]) => `"${name}"`).join(", ");
	// The lock has the keys of the blueprint alone, so no plan adds the others.
	const locked = lacking.filter(([key]) => input.fields?.has(key) ?? true);
	const unlocked = lacking.filter((each) => !locked.includes(each));
	if (lacking.length > 0)
		invalid(
			[
				`The table "${input.table}" of ${plan.entity} has no column ${named(lacking)}, and no change of the plan adds ${lacking.length === 1 ? "it" : "them"}.`,
				...(locked.length === 0
					? []
					: [
							`For ${named(locked)}, give app.migrate({ lock }) the lock of the shape the table has, which "afora schema lock" writes before the entity changes, or use a migration of your own.`,
						]),
				...(unlocked.length === 0
					? []
					: [
							`For ${named(unlocked)}, use a migration of your own: the lock does not record ${unlocked.length === 1 ? "it" : "them"}, as ${unlocked.length === 1 ? "it is no key" : "they are no keys"} of the blueprint (the version or the expiry of the entity, for instance).`,
						]),
				`When another entity over the same table adds ${lacking.length === 1 ? "it" : "them"}, migrate that one first, with entities: ["<its name>"].`,
			].join(" "),
		);
	return { statements, notes, undone, created: uniques.created };
}

/**
 * The rows of a query, whatever the driver gives. Some give a row as an array
 * (`sqlite-proxy`): `names` has the columns of the query, in their order.
 */
function rowsOf(
	result: unknown,
	names: readonly string[],
): Record<string, unknown>[] {
	const rows = Array.isArray(result)
		? result
		: (result as { rows?: unknown } | undefined)?.rows;
	if (!Array.isArray(rows)) return [];
	return rows.map((row) =>
		Array.isArray(row)
			? Object.fromEntries(names.map((name, index) => [name, row[index]]))
			: row,
	);
}

/** The columns of the pragmas of SQLite that are read. */
const TABLE_XINFO = [
	"cid",
	"name",
	"type",
	"notnull",
	"dflt_value",
	"pk",
	"hidden",
];
const INDEX_LIST = ["seq", "name", "unique", "origin", "partial"];
const INDEX_INFO = ["seqno", "cid", "name"];

/**
 * The SQL names of the columns `table` has in the database: on Postgres in
 * `schema`, or in the current one.
 */
export async function existingColumns(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	postgres: boolean,
	schema?: string,
): Promise<string[]> {
	if (postgres) {
		const result = await db.execute(
			sql`SELECT column_name FROM information_schema.columns WHERE table_schema = ${schema ?? sql`current_schema()`} AND table_name = ${storedNameOf(table, postgres)}`,
		);
		return rowsOf(result, ["column_name"]).map((row) =>
			String(row.column_name),
		);
	}
	// `table_info` leaves out the generated columns, which `hidden` has as 2 and
	// 3; 1 is a hidden column of a virtual table.
	const result = await db.all(sql.raw(`PRAGMA table_xinfo(${quote(table)})`));
	return rowsOf(result, TABLE_XINFO)
		.filter((row) => Number(row.hidden) !== 1)
		.map((row) => String(row.name));
}

/**
 * The columns of text of `table` that a statement can write, by name, with
 * whether each may be null: what the folded text and the words are kept in.
 */
export async function textColumnsOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	postgres: boolean,
	schema?: string,
): Promise<ReadonlyMap<string, boolean>> {
	if (postgres) {
		const names = ["column_name", "is_nullable"];
		const result = await db.execute(
			sql`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = ${schema ?? sql`current_schema()`} AND table_name = ${storedNameOf(table, postgres)} AND data_type IN ('text', 'character varying') AND is_generated = 'NEVER'`,
		);
		return new Map(
			rowsOf(result, names).map((row) => [
				String(row.column_name),
				row.is_nullable === "YES",
			]),
		);
	}
	const result = await db.all(sql.raw(`PRAGMA table_xinfo(${quote(table)})`));
	return new Map(
		rowsOf(result, TABLE_XINFO)
			.filter(
				(row) =>
					Number(row.hidden) === 0 && /char|clob|text/i.test(String(row.type)),
			)
			.map((row) => [
				foldOf(String(row.name), postgres),
				Number(row.notnull) === 0,
			]),
	);
}

/**
 * The names of `columns` that afora made: those `table` has the index of the
 * rows to fill for, which is over the ids and partial. Its name alone is no
 * sign of it.
 */
export async function madeColumnsOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	columns: readonly CopyColumn[],
	postgres: boolean,
	schema?: string,
): Promise<ReadonlySet<string>> {
	const pending = new Set(
		(await existingIndexes(db, table, postgres, schema))
			.filter(
				({ partial, unique, columns: [first, ...others] }) =>
					partial && !unique && first === "id" && others.length === 0,
			)
			.map(({ name }) => foldOf(name, postgres)),
	);
	return new Set(
		columns
			.filter(({ keys, what }) =>
				keys.some((key) =>
					pending.has(foldOf(pendingNameOf(table, key, what), postgres)),
				),
			)
			.map(({ name }) => name),
	);
}

/** The names the tables and the indexes of the current schema have. */
async function namesTaken(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	postgres: boolean,
): Promise<string[]> {
	const found = postgres
		? await db.execute(
				sql`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema()`,
			)
		: await db.all(sql`SELECT name FROM sqlite_master`);
	return rowsOf(found, ["name"]).map((row) => String(row.name));
}

/** The indexes of `table` in the database, on Postgres in `schema`, or in the current one. */
async function existingIndexes(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	postgres: boolean,
	schema?: string,
): Promise<TableIndex[]> {
	const rows = async (query: SQL, names: readonly string[]) =>
		rowsOf(postgres ? await db.execute(query) : await db.all(query), names);
	if (postgres) {
		// One row per column: the drivers agree on text, and not on arrays.
		const found = await rows(
			sql`SELECT i.relname AS name, x.indisunique AND x.indisvalid AS "isUnique", x.indpred IS NOT NULL AS "isPartial", COALESCE(o.contype::text, '') AS type, a.attname AS "column" FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace LEFT JOIN pg_constraint o ON o.conindid = x.indexrelid AND o.contype IN ('p', 'u') CROSS JOIN LATERAL unnest(x.indkey::int2[]) WITH ORDINALITY AS k(number, position) LEFT JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.number AND k.number > 0 WHERE n.nspname = ${schema ?? sql`current_schema()`} AND t.relname = ${storedNameOf(table, postgres)} AND k.position <= x.indnkeyatts ORDER BY i.relname, k.position`,
			["name", "isUnique", "isPartial", "type", "column"],
		);
		const indexes = new Map<
			string,
			TableIndex & { readonly columns: (string | null)[] }
		>();
		for (const row of found) {
			const name = String(row.name);
			const index = indexes.get(name) ?? {
				name,
				unique: row.isUnique === true,
				partial: row.isPartial === true,
				columns: [],
				kind:
					row.type === "p"
						? "primary"
						: row.type === "u"
							? "constraint"
							: "index",
			};
			index.columns.push(row.column == null ? null : String(row.column));
			indexes.set(name, index);
		}
		return [...indexes.values()];
	}
	const indexes: TableIndex[] = [];
	for (const row of await rows(
		sql.raw(`PRAGMA index_list(${quote(table)})`),
		INDEX_LIST,
	)) {
		const name = String(row.name);
		const columns = await rows(
			sql.raw(`PRAGMA index_info(${quote(name)})`),
			INDEX_INFO,
		);
		indexes.push({
			name,
			unique: Number(row.unique) === 1,
			partial: Number(row.partial) === 1,
			columns: columns.map((each) =>
				each.name == null ? null : String(each.name),
			),
			kind:
				row.origin === "pk"
					? "primary"
					: row.origin === "u"
						? "inline"
						: "index",
		});
	}
	return indexes;
}

/**
 * The columns of the keys afora added to an entity (`afora.addedKeys`) that its
 * table in the database lacks, for `app.migrate` to report in `check`, where
 * rows cannot be read without them. None when there is no such table, or when
 * another column is missing too: that one stays an error of the read.
 */
export async function missingColumnsOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
): Promise<{ readonly table: string; readonly columns: readonly string[] }> {
	const table = tableOf(settings, context);
	const postgres = isPostgres(table);
	const name = getTableName(table);
	const existing = await shielded(context.name, "migrate", () =>
		existingColumns(db, name, postgres, schemaOf(table, postgres)),
	);
	const found = new Set(existing.map((each) => foldOf(each, postgres)));
	const kept = new Set(
		keptOfTable(settings, context, table).map(({ property }) => property),
	);
	const added =
		(context.entity as { [ADDED_KEYS]?: readonly string[] })[ADDED_KEYS] ?? [];
	const lacking =
		found.size === 0
			? []
			: Object.entries(columnsOf(table))
					.filter(([key]) => !kept.has(key))
					.map(([key, column]) => ({
						key,
						name: columnNameOf(column, db.dialect as DdlDialect),
					}))
					.filter(({ name }) => !found.has(foldOf(name, postgres)));
	const columns = lacking.every(({ key }) => added.includes(key))
		? lacking.map(({ name }) => name)
		: [];
	return { table: name, columns };
}

/** The columns of a Drizzle table, by key. */
const columnsOf = (table: DrizzleTable): Record<string, Column> =>
	getTableColumns(table) as Record<string, Column>;

const isPostgres = (table: DrizzleTable): boolean =>
	isPostgresTable(Object.values(columnsOf(table)));

/** The code of a driver error, once `shielded` gave it. */
const codeOf = (error: unknown): unknown =>
	(error as { readonly details?: { readonly code?: unknown } }).details?.code;

/**
 * The other schema a name without one resolves to on Postgres, through the
 * `search_path`, when the current schema has no such table.
 */
async function elsewhereOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	name: string,
): Promise<string | undefined> {
	const [found] = rowsOf(
		await db.execute(
			sql`SELECT n.nspname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(${quote(name)}) AND n.nspname IS DISTINCT FROM current_schema()`,
		),
		["name"],
	);
	return found === undefined ? undefined : String(found.name);
}

/** Whether the database has `table`, in its schema or, without one, in the current one. */
async function exists(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: DrizzleTable,
): Promise<boolean> {
	const postgres = isPostgres(table);
	const columns = await existingColumns(
		db,
		getTableName(table),
		postgres,
		schemaOf(table, postgres),
	);
	return columns.length > 0;
}

/** The tables a set of tables needs created, and what they point to that nobody creates. */
interface Lacking {
	readonly tables: readonly DrizzleTable[];
	/** Why a foreign key cannot hold yet: its table is missing and not one of the provider. */
	readonly outside: readonly string[];
}

/**
 * Those of `roots` the database lacks, and the tables of the provider their
 * foreign keys point to, when it lacks them too. `written` has the names of
 * the tables already in the file of this run.
 */
async function lackingOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	roots: readonly DrizzleTable[],
	written: ReadonlySet<string>,
): Promise<Lacking> {
	const provided = new Set<DrizzleTable>(Object.values(settings.tables));
	const tables: DrizzleTable[] = [];
	const outside: string[] = [];
	const seen = new Set<string>();
	const queue = [...roots];
	for (const table of queue) {
		const postgres = isPostgres(table);
		const label = labelOf(table, postgres);
		if (seen.has(label) || written.has(label)) continue;
		seen.add(label);
		if (await exists(db, table)) continue;
		const elsewhere =
			postgres && schemaOf(table, postgres) === undefined
				? await elsewhereOf(db, getTableName(table))
				: undefined;
		// An empty table in the current schema would hide the one in use.
		if (elsewhere !== undefined)
			invalid(
				`The table "${label}" is in the schema "${elsewhere}", found through the search_path, and migrate works on the current schema only: make "${elsewhere}" the first of the search_path, or migrate the table with drizzle-kit.`,
			);
		tables.push(table);
		for (const target of referencedTablesOf(table, postgres)) {
			if (provided.has(target)) queue.push(target);
			else if (
				!(await exists(db, target)) &&
				// A foreign key finds a table through the search_path too.
				(!postgres ||
					schemaOf(target, postgres) !== undefined ||
					(await elsewhereOf(db, getTableName(target))) === undefined)
			)
				outside.push(
					`The table "${label}" has a foreign key to "${labelOf(target, postgres)}", which does not exist and is not one of the tables of the provider: create it first, or add it to tables.`,
				);
		}
	}
	return { tables, outside };
}

/**
 * Runs `statements` in one transaction. A driver error names the statement
 * that failed: DDL binds no parameters, so it holds no value of a row.
 */
async function apply(
	source: string,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	statements: readonly string[],
	postgres: boolean,
): Promise<void> {
	let current: string | undefined;
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific executor
	const each = async (executor: any, method: "execute" | "run") => {
		for (const statement of statements) {
			current = statement;
			await executor[method](sql.raw(statement));
		}
		current = undefined;
	};
	try {
		if (postgres) {
			// biome-ignore lint/suspicious/noExplicitAny: dialect specific transaction
			await db.transaction((tx: any) => each(tx, "execute"));
			return;
		}
		if (db.resultKind !== "sync") {
			// biome-ignore lint/suspicious/noExplicitAny: dialect specific transaction
			await db.transaction((tx: any) => each(tx, "run"));
			return;
		}
		db.run(sql`BEGIN`);
		try {
			for (const statement of statements) {
				current = statement;
				db.run(sql.raw(statement));
			}
			current = undefined;
			db.run(sql`COMMIT`);
		} catch (error) {
			db.run(sql`ROLLBACK`);
			throw error;
		}
	} catch (error) {
		throw driverFailure(
			error,
			source,
			"migrate",
			current === undefined ? {} : { statement: current },
		);
	}
}

/** The table of the journal: fixed, created by the provider, never migrated. */
const JOURNAL_TABLE = "afora_migrations";

/** The columns of the journal, by key of an entry. */
const JOURNAL_COLUMNS = {
	entity: snakeCaseOf("entity"),
	checksum: snakeCaseOf("checksum"),
	plan: snakeCaseOf("plan"),
	appliedAt: snakeCaseOf("appliedAt"),
	position: snakeCaseOf("position"),
} as const;

/**
 * The journal of the plans applied on `db`, in a table of its own
 * (`afora_migrations`) created with `CREATE TABLE IF NOT EXISTS` on first
 * use, the same on SQLite and Postgres: an entry is one row, keyed by entity
 * and checksum, with the plan as JSON text and its position among the plans
 * of its entity (the highest is the last applied). Its shape is fixed, as it
 * cannot migrate itself through the plans it records.
 *
 * `lacks` says whether the database lacks a table `context` reads, with
 * `createTables`, or a column or an index of folded text: `migrate` is then to
 * be called for a plan that is recorded, only to create them.
 */
function journalOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	turn: Turn,
	lacks?: (entity: string, context: RepositoryContext) => Promise<boolean>,
): MigrationJournal {
	const postgres = typeof db.all !== "function";
	const column = (key: keyof typeof JOURNAL_COLUMNS) =>
		sql.raw(quote(JOURNAL_COLUMNS[key]));
	const run = (query: ReturnType<typeof sql>) =>
		shielded(JOURNAL_TABLE, "journal", () =>
			postgres ? db.execute(query) : db.run(query),
		);
	const rows = async (query: ReturnType<typeof sql>, name: string) =>
		rowsOf(
			await shielded(JOURNAL_TABLE, "journal", () =>
				postgres ? db.execute(query) : db.all(query),
			),
			[name],
		);
	/** The journals there are by now, by their qualified name. */
	const ready = new Map<string, Promise<unknown>>();
	/**
	 * The journal of the current schema, created when it has none. A name alone
	 * would find that of another schema of the `search_path`, which a provider
	 * may change between two runs (one schema per tenant).
	 */
	const journal = async (): Promise<string> => {
		const [current] = postgres
			? await rows(sql`SELECT current_schema() AS name`, "name")
			: [];
		const table =
			current?.name == null
				? quote(JOURNAL_TABLE)
				: `${quote(String(current.name))}.${quote(JOURNAL_TABLE)}`;
		await ensure(table);
		return table;
	};
	const ensure = (table: string): Promise<unknown> => {
		const there = ready.get(table);
		if (there !== undefined) return there;
		const create = () =>
			run(
				sql.raw(
					`CREATE TABLE IF NOT EXISTS ${table} (${Object.entries(
						JOURNAL_COLUMNS,
					)
						.map(
							([key, name]) =>
								`${quote(name)} ${key === "position" ? "integer" : "text"} NOT NULL`,
						)
						.join(
							", ",
						)}, PRIMARY KEY (${quote(JOURNAL_COLUMNS.entity)}, ${quote(JOURNAL_COLUMNS.checksum)}))`,
				),
			);
		const created = create()
			.catch((error: unknown) => {
				// Two processes on a new Postgres database: IF NOT EXISTS does not
				// keep the second from failing, and the table is there by now.
				if (codeOf(error) !== "23505") throw error;
				return create();
			})
			.catch((error: unknown) => {
				ready.delete(table);
				throw error;
			});
		ready.set(table, created);
		return created;
	};
	/** The checksum of the last plan recorded for `entity`. */
	const latestOf = async (table: string, entity: string): Promise<unknown> => {
		const found = await rows(
			sql`SELECT ${column("checksum")} AS checksum FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entity} ORDER BY ${column("position")} DESC LIMIT 1`,
			"checksum",
		);
		return (found[0] as { checksum?: unknown } | undefined)?.checksum;
	};
	/**
	 * Runs `work` on the journal, in a turn. A journal made before may be gone,
	 * with the transaction it was made in: when `work` fails, it is made again.
	 */
	const using = <Result>(work: (table: string) => Promise<Result>) =>
		turn("share", async () => {
			const known = ready.size > 0;
			try {
				return await work(await journal());
			} catch (error) {
				ready.clear();
				if (!known) throw error;
				return work(await journal());
			}
		});
	const applied = async (
		entity: string,
		checksum: string,
		context?: RepositoryContext,
	) => {
		const last = await using((table) => latestOf(table, entity));
		if (last !== checksum) return false;
		return (
			context === undefined ||
			!(await turn("share", async () => lacks?.(entity, context)))
		);
	};
	const record = (entry: MigrationJournalEntry) =>
		using(async (table) => {
			if ((await latestOf(table, entry.entity)) === entry.checksum) return;
			// The last of its entity, also when it was recorded before another.
			await run(
				sql`INSERT INTO ${sql.raw(table)} (${column("entity")}, ${column("checksum")}, ${column("plan")}, ${column("appliedAt")}, ${column("position")}) VALUES (${entry.entity}, ${entry.checksum}, ${JSON.stringify(entry.plan)}, ${entry.appliedAt}, (SELECT COALESCE(MAX(${column("position")}), 0) + 1 FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entry.entity})) ON CONFLICT (${column("entity")}, ${column("checksum")}) DO UPDATE SET ${column("plan")} = excluded.${column("plan")}, ${column("appliedAt")} = excluded.${column("appliedAt")}, ${column("position")} = excluded.${column("position")}`,
			);
		});
	return Object.freeze({ applied, record });
}

/**
 * The keys of `entity` the lock records: those of its blueprint, without the
 * ones `entityOf` adds (its identity, `versioned`, `expires: { after }`).
 */
function lockedKeysOf(entity: object): ReadonlySet<string> | undefined {
	const { blueprint, [EntitySettings]: settings } = entity as {
		readonly blueprint?: { readonly properties?: object };
		readonly [EntitySettings]?: {
			readonly versioned?: boolean;
			readonly expires?: object;
		};
	};
	if (blueprint?.properties === undefined) return undefined;
	const keys = new Set(Object.keys(blueprint.properties));
	for (const key of ENTITY_IDENTITY_KEYS) keys.delete(key);
	if (settings?.versioned === true) keys.delete("version");
	if (settings?.expires !== undefined && "after" in settings.expires)
		keys.delete("expiresAt");
	return keys;
}

/** drizzle-kit splits the statements of a migration file at this text. */
const SEPARATOR = "--> statement-breakpoint";
const BREAKPOINT = `\n${SEPARATOR}\n`;

/**
 * The tables `context` reads: its own, those of the previous names of its
 * entity, and that of the counters when it has sequences.
 */
function tablesRead(
	settings: Settings,
	context: RepositoryContext,
): DrizzleTable[] {
	const previous =
		(
			context.entity as {
				readonly [EntitySettings]?: {
					readonly previousNames?: readonly string[];
				};
			}
		)[EntitySettings]?.previousNames ?? [];
	const table = tableOf(settings, context);
	const counters =
		settings.tables[SEQUENCES_TABLE] ??
		drizzleSequencesTable(isPostgres(table) ? "postgres" : "sqlite");
	return [
		table,
		...previous
			.map(
				(name) => settings.tables[`${name}Repository`] ?? settings.tables[name],
			)
			.filter((table) => table !== undefined),
		...(context.sequences === undefined ? [] : [counters]),
	];
}

/** The columns of folded text and of words of the table of `context`. */
const keptOfTable = (
	settings: Settings,
	context: RepositoryContext,
	table: DrizzleTable,
) => {
	const columns = columnsOf(table);
	return keptColumnsOf(
		table,
		columns,
		foldedColumnsOf(table, context.entity, columns, settings),
	);
};

/** Throws when a column in the place of one of `kept`, those of a table of `drizzleTableOf`, is not made to keep a text. */
async function assertKeepsText(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
	table: DrizzleTable,
	kept: readonly KeptColumn[],
	existing: ReadonlySet<string>,
): Promise<void> {
	if (kept.length === 0) return;
	const postgres = isPostgres(table);
	const name = getTableName(table);
	const texts = await textColumnsOf(db, name, postgres);
	for (const { column, key, what } of kept) {
		const own = columnNameOf(column, db.dialect as DdlDialect);
		const stored = foldOf(own, postgres);
		if (!existing.has(stored) || texts.get(stored) === true) continue;
		throw new InvalidRepositoryDeclaration({
			source: context.name,
			details: {
				reason: `The table "${name}" has a column "${own}" that is no text that may be null, where the ${what} of "${key}" would be kept: rename it with a migration of your own.`,
			},
		});
	}
}

/** What `foldedStatementsOf` gives, in the order it is run. */
interface FoldedStatements {
	/** What goes before the changes of the plan. */
	readonly before: string[];
	readonly columns: string[];
	/** What takes as long as the table is big. */
	readonly indexes: string[];
}

/**
 * The names of the searches the database has over `table`, of these keys or of
 * others: the indexes of Postgres and, on SQLite, those whose objects are all
 * there. `stale` has those that are not `declared`. One is afora's by what it is
 * made of, and not by its name alone.
 */
async function searchesOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: DrizzleTable,
	postgres: boolean,
	indexes: readonly string[],
	declared: ReadonlySet<string>,
): Promise<{ readonly lacking: boolean; readonly stale: string[] }> {
	const name = getTableName(table);
	const wanted = searchOfTable.get(table)?.name;
	if (postgres) {
		const named = indexes.filter(
			(index) => !declared.has(index) && isSearchName(index, name, postgres),
		);
		if (named.length === 0) return { lacking: false, stale: [] };
		const made = new Set(
			rowsOf(
				await db.execute(
					sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = ${storedNameOf(name, postgres)}`,
				),
				["indexname", "indexdef"],
			)
				.filter(({ indexdef }) =>
					/ USING gin \(to_tsvector\(.*COALESCE\(/is.test(String(indexdef)),
				)
				.map(({ indexname }) => String(indexname)),
		);
		return { lacking: false, stale: named.filter((index) => made.has(index)) };
	}
	const triggers = rowsOf(
		await db.all(
			sql`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ${name}`,
		),
		["name", "sql"],
	);
	const found = new Set(
		triggers.flatMap((trigger) => {
			const search = String(trigger.name).replace(
				/_(insert|update|delete)$/,
				"",
			);
			return isSearchName(search, name, postgres) &&
				String(trigger.sql).includes(
					`DELETE FROM ${quote(search)} WHERE rowid = (SELECT "n" FROM ${quote(`${search}_ids`)}`,
				)
				? [search]
				: [];
		}),
	);
	const objects = searchObjectsOf(table, postgres);
	const there = new Set(
		objects.length === 0 ? [] : await namesTaken(db, postgres),
	);
	const lacking = objects.some((object) => !there.has(object));
	return {
		lacking,
		// One left half made is made again.
		stale: [
			...[...found].filter((search) => !declared.has(search)),
			...(lacking && wanted !== undefined ? [wanted] : []),
		],
	};
}

/**
 * The DDL of the columns of folded text and of words the table of `context`
 * lacks, and of the indexes `drizzleTableOf` gave them, with the search of the
 * words in the place of one over other keys. What is no longer declared goes:
 * the search first, as SQLite drops no column a trigger reads, and the index of
 * the rows still to be filled, without which a column that is declared again
 * holds what nobody kept, so it is emptied for the fill. No plan has them, since the text of
 * a repository is not in the lock of its entity; none for a table that does
 * not exist.
 */
async function foldedStatementsOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
): Promise<FoldedStatements> {
	const table = tableOf(settings, context);
	const kept = keptOfTable(settings, context, table);
	const postgres = isPostgres(table);
	const name = getTableName(table);
	const none = { before: [], columns: [], indexes: [] };
	const encrypted = [
		...((
			context.entity as {
				readonly [EntitySettings]?: {
					readonly encryption?: { readonly keys: ReadonlySet<string> };
				};
			}
		)[EntitySettings]?.encryption?.keys ?? []),
	];
	const derives = textOfTable.has(table);
	if (kept.length === 0 && !derives && encrypted.length === 0) return none;
	const existing = new Set(
		(await existingColumns(db, name, postgres)).map((each) =>
			foldOf(each, postgres),
		),
	);
	if (existing.size === 0) return none;
	const { dialect } = settings;
	// Whether a key was searched before it was encrypted, which may have been the
	// last of the table: what found its words goes with it. The index of the rows
	// to fill stays: it tells `copiesInClear` that the column is no other's.
	const left = copyColumnsOf(
		{ entity: context.entity, columns: columnsOf(table) },
		encrypted,
		dialect,
	).filter(({ name: column }) => existing.has(foldOf(column, postgres)));
	const made =
		left.length === 0
			? new Set<string>()
			: await madeColumnsOf(db, name, left, postgres);
	const tells = new Set(
		left
			.filter((column) => made.has(column.name))
			.flatMap(({ keys, what }) =>
				keys.map((key) => foldOf(pendingNameOf(name, key, what), postgres)),
			),
	);
	const derived = derives || made.size > 0;
	if (derives) await assertKeepsText(db, context, table, kept, existing);
	const columns = kept
		.map(({ column }) => columnNameOf(column, dialect))
		.filter((column) => !existing.has(foldOf(column, postgres)))
		.map(
			(column) =>
				`ALTER TABLE ${quote(name)} ADD COLUMN ${quote(column)} text;`,
		);
	const taken = (await existingIndexes(db, name, postgres)).map(
		(index) => index.name,
	);
	const has = new Set(taken.map((index) => foldOf(index, postgres)));
	const indexes = new Set(
		[...(textOfTable.get(table)?.indexes ?? [])].filter(
			(index) => !has.has(foldOf(index, postgres)),
		),
	);
	// Those of every entity over the same table.
	const same = Object.values(settings.tables).filter(
		(each) => getTableName(each) === name,
	);
	const declared = new Set(
		[table, ...same].flatMap((each) => [
			...[...(textOfTable.get(each)?.indexes ?? [])].map((index) =>
				foldOf(index, postgres),
			),
			...(searchOfTable.has(each)
				? [(searchOfTable.get(each) as { name: string }).name]
				: []),
		]),
	);
	const searches = derived
		? await searchesOf(db, table, postgres, taken, declared)
		: { lacking: false, stale: [] };
	const idle = derived
		? taken.filter(
				(index) =>
					isPendingWords(index, name) &&
					!declared.has(foldOf(index, postgres)) &&
					!tells.has(foldOf(index, postgres)),
			)
		: [];
	const old = derived
		? kept.filter(
				({ key, column, what }) =>
					what === "text to search" &&
					existing.has(foldOf(columnNameOf(column, dialect), postgres)) &&
					!has.has(foldOf(pendingNameOf(name, key, "words"), postgres)),
			)
		: [];
	return {
		before: postgres ? [] : searches.stale.flatMap(dropSearchOf),
		columns,
		indexes: [
			...[...(postgres ? searches.stale : []), ...idle].map(
				(index) => `DROP INDEX IF EXISTS ${quote(index)};`,
			),
			...old.map(({ column }) => {
				const kept = quote(columnNameOf(column, dialect));
				return `UPDATE ${quote(name)} SET ${kept} = NULL WHERE ${kept} IS NOT NULL;`;
			}),
			...indexStatementsOf(table, indexes, dialect, postgres),
			...(searches.lacking
				? searchStatementsOf(table, columnsOf(table), dialect)
				: []),
		],
	};
}

/**
 * What a provider with `migrations` has: its `migrate` and, with `"apply"`,
 * its `journal`. A file is applied later by drizzle-kit, which keeps its own
 * history. Both work in a `turn`, on a database that has a single connection.
 */
export function evolutionOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
	createTables: boolean,
	turn: Turn = (_, work) => work(),
): {
	readonly migrate: ReturnType<typeof migrateOf>;
	readonly journal?: MigrationJournal;
} {
	/** The entities whose recorded plan comes again for what is missing alone. */
	const recorded = new Set<string>();
	const bring = migrateOf(settings, db, migrations, createTables, recorded);
	const migrate: typeof bring = (...given) =>
		turn("alone", () => bring(...given));
	if (migrations !== "apply") return { migrate };
	const lacks = async (entity: string, context: RepositoryContext) => {
		recorded.delete(entity);
		const lacking = await shielded(context.name, "migrate", async () => {
			if (createTables) {
				const roots = tablesRead(settings, context);
				const { tables } = await lackingOf(settings, db, roots, new Set());
				if (tables.length > 0) return true;
			}
			const folded = await foldedStatementsOf(settings, db, context);
			return [folded.before, folded.columns, folded.indexes].some(
				(each) => each.length > 0,
			);
		});
		if (lacking) recorded.add(entity);
		return lacking;
	};
	return { migrate, journal: journalOf(db, turn, lacks) };
}

/**
 * The `migrate` of a provider with `migrations`: the DDL of the plan, run on
 * `db` (`"apply"`) or written to `file`, which gives `{ deferred: true }` so
 * `app.migrate` leaves the backfill for after the file is applied.
 *
 * One `app.migrate` calls `migrate` once per entity, so the file gathers the
 * plans of distinct entities, and a plan for an entity the run has seen
 * already is the next run: it starts the file over instead of adding to it.
 *
 * With `createTables`, the tables `context` reads that the database lacks are
 * created first, with those their foreign keys point to, and with the unique
 * keys of their entities (`related`, for those of the others) that their Drizzle
 * tables do not declare. A table created has the shape the plan leads to, so
 * nothing of the plan is left to do on it.
 * Nothing of it is done either on the table of an entity in `recorded`, whose
 * plan the journal has: it is there for the tables that are missing.
 */
function migrateOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
	createTables: boolean,
	recorded: Set<string>,
): (
	context: RepositoryContext,
	plan: MigrationPlan,
	related?: readonly Related[],
) => Promise<MigrationResult> {
	let run = new Set<string>();
	/** The tables created in this run, on the database or in the file. */
	let fresh = new Set<string>();
	/** The names of the indexes written to the file in this run. */
	let indexed = new Set<string>();
	let written = false;

	/** The DDL that creates `tables`, and the names of their indexes. */
	const creating = async (
		tables: readonly DrizzleTable[],
		repositories: readonly Related[],
		postgres: boolean,
	): Promise<{ statements: string[]; names: string[] }> => {
		const dialect = db.dialect as DdlDialect;
		const statements = createStatementsOf(tables, dialect, postgres);
		const declared = tables.map((table) =>
			declaredIndexesOf(table, dialect, postgres),
		);
		const names = declared.flat().map((index) => index.name);
		if (tables.length === 0) return { statements, names };
		const taken = await namesTaken(db, postgres);
		for (const [position, table] of tables.entries()) {
			const uniques = uniqueKeysOf({
				table: getTableName(table),
				postgres,
				indexes: declared[position] ?? [],
				taken: new Set([...taken, ...indexed, ...names]),
			});
			const columns = columnNamesOf(columnsOf(table), dialect, postgres);
			for (const { entity, name, unique, scope } of repositories) {
				const own =
					settings.tables[name] ?? settings.tables[entityNameOf(entity)];
				if (own !== table) continue;
				// Its own migrate refuses a table with no column for the scope.
				if (scope !== undefined && !columns.has(scope.key)) continue;
				for (const key of unique)
					if (key !== "id" && columns.has(key))
						statements.push(
							...uniques.add(uniqueColumnsOf(key, scope?.key, columns)),
						);
			}
			names.push(...uniques.created);
		}
		return { statements, names };
	};

	/** Runs the DDL of the tables missing among `roots` on `db`. */
	const create = async (
		source: string,
		roots: readonly DrizzleTable[],
		repositories: readonly Related[],
	) => {
		const lacking = () =>
			shielded(source, "migrate", () =>
				lackingOf(settings, db, roots, new Set()),
			);
		let { tables, outside } = await lacking();
		while (tables.length > 0) {
			if (outside[0] !== undefined) invalid(outside[0]);
			const postgres = isPostgres(tables[0]);
			const { statements } = await shielded(source, "migrate", () =>
				creating(tables, repositories, postgres),
			);
			try {
				await apply(source, db, statements, postgres);
				for (const table of tables) fresh.add(labelOf(table, postgres));
				return;
			} catch (error) {
				// Another process may have created some of them meanwhile: go on
				// with the rest, unless as many are missing as before.
				const left = await lacking();
				if (left.tables.length >= tables.length) throw error;
				({ tables, outside } = left);
			}
		}
	};

	const migrate = async (
		context: RepositoryContext,
		plan: MigrationPlan,
		related: readonly Related[] = [],
	): Promise<MigrationResult> => {
		if (run.has(plan.entity)) {
			run = new Set();
			fresh = new Set();
			indexed = new Set();
			written = false;
		}
		run.add(plan.entity);
		const applied = recorded.delete(plan.entity);
		const table = tableOf(settings, context);
		const kept = new Set(
			keptOfTable(settings, context, table).map(({ property }) => property),
		);
		// Those of folded text and of words are of no key, so no change of the plan has them.
		const columns = Object.fromEntries(
			Object.entries(columnsOf(table)).filter(([key]) => !kept.has(key)),
		);
		const postgres = isPostgres(table);
		const name = getTableName(table);
		const label = labelOf(table, postgres);
		const read = () =>
			shielded(context.name, "migrate", () =>
				existingColumns(db, name, postgres),
			);
		let existing = await read();
		const schema = (context as { readonly schema?: unknown }).schema;
		const dialect = db.dialect as DdlDialect;
		const fields = lockedKeysOf(context.entity);
		const against = (
			has: readonly string[],
			indexes: readonly TableIndex[],
			taken: readonly string[],
		) =>
			migrationOf({
				table: name,
				postgres,
				dialect,
				indexes,
				taken: new Set([...taken, ...indexed]),
				unique: context.unique,
				...(fields === undefined ? {} : { fields }),
				addedKeys: (context.entity as { [ADDED_KEYS]?: readonly string[] })[
					ADDED_KEYS
				],
				file: migrations !== "apply",
				columns,
				existing: has,
				plan,
				...(context.scope === undefined ? {} : { scope: context.scope.key }),
				...(schema === undefined
					? {}
					: {
							schemaVersion: {
								column: versionPropertyOf(
									columns,
									settings.schemaVersionColumn,
								),
								name: settings.schemaVersionColumn,
							},
						}),
			});
		const statements: string[] = [];
		const notes: string[] = [];
		const undone: string[] = [];
		if (createTables) {
			if (existing.length === 0) {
				// What the repository would refuse later is refused before the
				// table is created: its scope, and a column the entity needs.
				mappingOf(settings, context);
				against(
					[...columnNamesOf(columns, dialect, postgres).values()],
					[],
					[],
				);
			}
			const roots = tablesRead(settings, context);
			const repositories = [context, ...related];
			if (migrations === "apply") {
				await create(context.name, roots, repositories);
				if (existing.length === 0) existing = await read();
			} else {
				const { tables, outside } = await shielded(
					context.name,
					"migrate",
					() => lackingOf(settings, db, roots, fresh),
				);
				notes.push(...outside);
				const made = await shielded(context.name, "migrate", () =>
					creating(tables, repositories, postgres),
				);
				statements.push(...made.statements);
				for (const each of made.names) indexed.add(each);
				for (const each of tables) fresh.add(labelOf(each, postgres));
			}
		}
		if (existing.length === 0 && !fresh.has(label)) {
			const own = schemaOf(table, postgres);
			if (own !== undefined)
				invalid(
					`The table "${name}" of ${plan.entity} is declared in the schema "${own}", and migrate works on the current schema only: migrate it with drizzle-kit, or a migration of your own.`,
				);
			invalid(
				`The table "${name}" of ${plan.entity} does not exist: create it first (drizzle-kit, or a migration of your own), or give the provider createTables: true.`,
			);
		}
		// The counters of its sequences, when the database has no table for them;
		// createTables made it with the others.
		if (
			!createTables &&
			context.sequences !== undefined &&
			(
				await shielded(context.name, "migrate", () =>
					existingColumns(db, SEQUENCES_TABLE, postgres),
				)
			).length === 0
		)
			statements.push(sequencesDdlOf(postgres));
		if (!applied && !fresh.has(label)) {
			const changes = await shielded(context.name, "migrate", async () =>
				against(
					existing,
					await existingIndexes(db, name, postgres),
					await namesTaken(db, postgres),
				),
			);
			statements.push(...changes.statements);
			notes.push(...changes.notes);
			undone.push(...changes.undone);
			for (const each of changes.created) indexed.add(each);
		}
		// The indexes over the folded text, which take as long as the table is big.
		const slow: string[] = [];
		if (!fresh.has(label)) {
			const folded = await shielded(context.name, "migrate", () =>
				foldedStatementsOf(settings, db, context),
			);
			statements.unshift(...folded.before);
			statements.push(...folded.columns);
			slow.push(...folded.indexes);
		}
		const result = (deferred: boolean): MigrationResult =>
			deferred || undone.length > 0
				? {
						...(deferred ? { deferred: true } : {}),
						...(undone.length > 0 ? { notes: undone } : {}),
					}
				: undefined;
		if (migrations === "apply") {
			// Apart: a new column locks its table, for reads too, until its
			// transaction ends. A run stopped between the two brings the indexes
			// the next time, as the database lacks them.
			try {
				for (const each of [statements, slow])
					if (each.length > 0) await apply(context.name, db, each, postgres);
			} catch (error) {
				// Another process may have added some of the columns meanwhile: go
				// on with what is still lacking, unless the table has no more now.
				if ((await read()).length <= existing.length) throw error;
				if (applied) recorded.add(plan.entity);
				return migrate(context, plan, related);
			}
			return result(false);
		}
		statements.push(...slow);
		if (statements.length === 0) {
			// Its table is in the file already, for the foreign key of another.
			if (existing.length === 0) return result(true);
			// Nothing to write: the table is up to date, the backfill can run.
			return result(false);
		}
		if (statements.some((statement) => statement.includes(SEPARATOR)))
			invalid(
				`A name or a default of ${plan.entity} has the text "${SEPARATOR}", where drizzle-kit splits a file.`,
			);
		const comments = notes.map(
			(note) => `-- ${`${plan.entity}: ${note}`.replace(/[\r\n]+/g, " ")}\n`,
		);
		const text = `${comments.join("")}${statements.join(BREAKPOINT)}`;
		const { appendFile, mkdir, writeFile } = await import("node:fs/promises");
		const { dirname } = await import("node:path");
		await mkdir(dirname(migrations.file), { recursive: true });
		if (written)
			await appendFile(migrations.file, `${BREAKPOINT.trimStart()}${text}\n`);
		else await writeFile(migrations.file, `${text}\n`);
		written = true;
		return result(true);
	};
	return migrate;
}
