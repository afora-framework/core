import { InvalidRepositoryDeclaration } from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import {
	type Column,
	getTableColumns,
	getTableName,
	is,
	SQL,
	sql,
} from "drizzle-orm";
import { driverFailure, shielded } from "./driver-error";
import { distinctUniqueNameOf, storedNameOf, uniqueNameOf } from "./names";
import {
	type DrizzleProviderOptions,
	type Settings,
	tableOf,
	versionPropertyOf,
} from "./provider";
import type { Turn } from "./turns";

/**
 * The part of a `SchemaPlan` of `@afora/core` the provider reads, written out
 * so the package keeps building against versions of the core without it.
 */
export interface MigrationPlan {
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
 * not run on the database (written to a file), so the backfill waits for it.
 * Written out like `MigrationPlan`, for versions of the core without it.
 */
export type MigrationResult = undefined | { readonly deferred: true };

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
	applied(entity: string, checksum: string): Promise<boolean>;
	record(entry: MigrationJournalEntry): Promise<void>;
}

/** The DDL of a plan, and notes on what it leaves to a migration of your own. */
interface Migration {
	readonly statements: readonly string[];
	readonly notes: readonly string[];
}

/** What `migrate` uses of the dialect of a Drizzle database. */
export interface Dialect {
	/** The `casing` of the database, which names the columns that declare no name. */
	readonly casing?: {
		getColumnCasing(column: Column): string;
		convert?(key: string): string;
	};
	sqlToQuery(query: SQL, source: "indexes"): { readonly sql: string };
}

/** What has the name of an index: its table, but for another relation of Postgres, and its columns. */
interface NamedIndex {
	readonly table?: string;
	readonly columns: readonly string[];
}

/** The input of `migrationOf`: one table as declared and as the database has it. */
interface MigrationInput {
	readonly table: string;
	readonly postgres: boolean;
	readonly dialect: Dialect;
	/**
	 * The indexes that have a name the plan may use, by that name as `foldOf`
	 * gives it: kept up to date with the statements.
	 */
	readonly indexes: Map<string, NamedIndex>;
	/** The columns of the Drizzle table, by key. */
	readonly columns: Readonly<Record<string, Column>>;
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

export const quote = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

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

/** A name as the database compares it: SQLite regardless of the case. */
const foldOf = (name: string, postgres: boolean): string =>
	postgres ? storedNameOf(name, postgres) : name.toLowerCase();

/** The SQL name of a column, by the `casing` of the database when it declares none. */
export const columnNameOf = (column: Column, dialect: Dialect): string =>
	dialect.casing?.getColumnCasing(column) ?? column.name;

/** A value as an SQL literal, when it has one. */
function literalOf(value: unknown, postgres: boolean): string | undefined {
	if (typeof value === "number" || typeof value === "bigint")
		return String(value);
	if (typeof value === "boolean")
		return postgres ? String(value) : value ? "1" : "0";
	if (value instanceof Date) return `'${value.toISOString()}'`;
	if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
	if (value instanceof Uint8Array) {
		const hex = [...value]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("");
		return postgres ? `'\\x${hex}'` : `X'${hex}'`;
	}
	if (Array.isArray(value) || (typeof value === "object" && value !== null))
		return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
	return undefined;
}

/** The `default` of a column as it stores it, in SQL; an expression as it is. */
function defaultOf(
	column: Column,
	dialect: Dialect,
	postgres: boolean,
): string | undefined {
	const value: unknown = column.default;
	if (value === undefined || value === null) return undefined;
	const stored = is(value, SQL) ? value : column.mapToDriverValue(value);
	// DDL binds no values: they are written in.
	return is(stored, SQL)
		? dialect.sqlToQuery(sql`${stored}`.inlineParams(), "indexes").sql
		: literalOf(stored, postgres);
}

/**
 * The definition of an added column: its SQL type, nullable unless it is
 * `notNull` with a `default` that fills the rows already stored.
 */
function definitionOf(
	column: Column,
	dialect: Dialect,
	postgres: boolean,
): string {
	const type = column.getSQLType();
	const fill = defaultOf(column, dialect, postgres);
	if (fill === undefined) return type;
	return column.notNull
		? `${type} NOT NULL DEFAULT ${fill}`
		: `${type} DEFAULT ${fill}`;
}

/** The unique index of a key: the columns it is on, and the names it may have. */
interface UniqueIndex {
	readonly columns: readonly string[];
	readonly names: readonly string[];
}

/**
 * The unique indexes `key` may have, the one it is declared with first: on its
 * column or, in a scoped repository, on (scope column, column), the id staying
 * unique in the whole table. Each has the usual name, one of its own for when
 * another index has that, and, to drop it, that of the keys.
 */
function uniqueIndexesOf(
	table: string,
	key: string,
	scope: string | undefined,
	nameOf: (key: string) => string,
): readonly [UniqueIndex, ...UniqueIndex[]] {
	const on = (keys: readonly string[]): UniqueIndex => {
		const columns = keys.map(nameOf);
		return {
			columns,
			names: [
				...new Set([
					uniqueNameOf(table, columns),
					distinctUniqueNameOf(table, columns),
					uniqueNameOf(table, keys),
				]),
			],
		};
	};
	return scope === undefined || key === scope || key === "id"
		? [on([key])]
		: [on([scope, key]), on([key])];
}

/** The SQL name of the column of a key, or the key when the table has no column for it. */
const namerOf =
	(columns: Readonly<Record<string, Column>>, dialect: Dialect) =>
	(key: string): string => {
		const column = columns[key];
		return column ? columnNameOf(column, dialect) : key;
	};

/**
 * The DDL of the structural changes of `plan` on one table, against the
 * columns it has: an added key is an `ADD COLUMN` of its Drizzle column, a
 * renamed one a `RENAME COLUMN` from its previous key, a removed one a
 * `DROP COLUMN` only when `plan.destructive`, a new unique key a unique index
 * (and a removed one drops it, as an index or, on Postgres, a constraint),
 * and the schema version gets its column. A column has the name the database
 * gives it (`casing`). The column of a renamed key is found by the previous
 * key with the casing, as it is or in snake_case; when the table has
 * none, the new column is added empty with a note in a file, and the
 * migration is refused when applied, since the values would be lost. A column
 * the Drizzle table uses is never dropped, nor taken for a renamed key. What is
 * applied already is skipped, so it can run again. Nested keys live in JSON
 * columns and other changes (types, constraints) in the data: the upgrade on
 * read and the backfill handle them. When applied, a column of the Drizzle
 * table that the table lacks and no change adds is refused.
 */
function migrationOf(input: MigrationInput): Migration {
	const { columns, dialect, plan, postgres } = input;
	const table = quote(input.table);
	const fold = (name: string) => foldOf(name, postgres);
	const existing = new Set(input.existing.map(fold));
	const names = Object.values(columns).map((column) =>
		columnNameOf(column, dialect),
	);
	const inUse = new Set(names.map(fold));
	const statements: string[] = [];
	/** Statements that need the columns the other changes add. */
	const afterwards: (() => string)[] = [];
	const notes: string[] = [];
	const skip = (change: string) =>
		notes.push(
			`${change} is left to the upgrade on read and the backfill, or a migration of your own.`,
		);
	const nameOf = namerOf(columns, dialect);
	/** Whether the index `name` is on `on` of this table, or none has the name. */
	const isOwn = (name: string, on: readonly string[]): boolean => {
		const index = input.indexes.get(fold(name));
		if (index === undefined) return true;
		return (
			index.table !== undefined &&
			fold(index.table) === fold(input.table) &&
			// It has no columns when it is on an expression.
			(index.columns.length === 0 ||
				on.every((column) =>
					index.columns.some((each) => fold(each) === fold(column)),
				))
		);
	};
	/** The statement for the unique index of `key`. */
	const addUnique = (key: string, { columns: on, names }: UniqueIndex) => {
		// SQLite reads an unknown column as a text: one row would fill the index.
		if (!input.file && !columns[key] && !existing.has(fold(nameOf(key))))
			invalid(
				`"${key}" is a unique key of ${plan.entity}, but its table has no column for it: add the column first.`,
			);
		const index = names.slice(0, 2).find((each) => isOwn(each, on));
		if (index === undefined)
			return invalid(
				`The unique index of "${key}" of ${plan.entity} needs a name, and another one has "${names[0]}": create the index with a migration of your own.`,
			);
		input.indexes.set(fold(index), { table: input.table, columns: on });
		return `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(index)} ON ${table} (${on.map(quote).join(", ")});`;
	};
	const add = (key: string) => {
		const column = columns[key];
		if (!column) {
			return invalid(
				`"${key}" was added to ${plan.entity}, but its Drizzle table has no column for it: declare the column first.`,
			);
		}
		const name = columnNameOf(column, dialect);
		if (existing.has(fold(name))) return;
		statements.push(
			`ALTER TABLE ${table} ADD COLUMN ${quote(name)} ${definitionOf(column, dialect, postgres)};`,
		);
		existing.add(fold(name));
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
				break;
			case "renamed": {
				const from = change.from;
				const to = nameOf(key);
				if (from === undefined) {
					skip(`renamed "${key}"`);
					break;
				}
				if (existing.has(fold(to))) break;
				const cased = dialect.casing?.convert?.(from) ?? from;
				const candidates = [...new Set([cased, from, snakeCaseOf(from)])];
				const source = candidates.find(
					(name) => existing.has(fold(name)) && !inUse.has(fold(name)),
				);
				if (source !== undefined) {
					statements.push(
						`ALTER TABLE ${table} RENAME COLUMN ${quote(source)} TO ${quote(to)};`,
					);
					existing.delete(fold(source));
					existing.add(fold(to));
					break;
				}
				const missing = candidates.map((name) => `"${name}"`).join(" or ");
				if (!input.file) {
					invalid(
						`"${key}" of ${plan.entity} was renamed from "${from}", but the table "${input.table}" has no column ${missing} to rename that no other key uses: rename it with a migration of your own, or use migrations: { file } to add "${to}" empty.`,
					);
				}
				notes.push(
					`renamed "${key}" from "${from}": the table has no column ${missing}, so "${to}" is added empty; move the values with a migration of your own.`,
				);
				add(key);
				break;
			}
			case "removed": {
				const name = nameOf(key);
				if (!plan.destructive) skip(`removed "${key}" (destructive)`);
				else if (inUse.has(fold(name)))
					notes.push(
						`removed "${key}": the column "${name}" is kept, since the Drizzle table uses it.`,
					);
				else if (existing.has(fold(name))) {
					statements.push(`ALTER TABLE ${table} DROP COLUMN ${quote(name)};`);
					existing.delete(fold(name));
				}
				break;
			}
			case "unique-added": {
				const scope = input.scope;
				const [index] = uniqueIndexesOf(input.table, key, scope, nameOf);
				if (scope === undefined || index.columns.length === 1) {
					statements.push(addUnique(key, index));
					break;
				}
				// After the other changes, which may add the column of the scope.
				afterwards.push(() => {
					const tenant = nameOf(scope);
					if (!columns[scope] || !existing.has(fold(tenant))) {
						invalid(
							`${plan.entity} is scoped by "${scope}", but its table has no column "${tenant}": add it (and fill it) before the unique index of "${key}", see the README.`,
						);
					}
					return addUnique(key, index);
				});
				break;
			}
			case "unique-removed": {
				// Alone too: the repository may have been scoped since.
				const indexes = uniqueIndexesOf(input.table, key, input.scope, nameOf);
				for (const { columns: on, names } of [...indexes].reverse()) {
					const [usual, ...others] = names;
					const own = [
						...(isOwn(usual as string, on) ? [usual as string] : []),
						...others.filter(
							(each) => input.indexes.has(fold(each)) && isOwn(each, on),
						),
					];
					for (const each of own) {
						const index = quote(each);
						input.indexes.delete(fold(each));
						// drizzle-kit declares `.unique()` as a constraint on Postgres.
						if (postgres)
							statements.push(
								`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${index};`,
							);
						statements.push(`DROP INDEX IF EXISTS ${index};`);
					}
				}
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
	for (const later of afterwards) statements.push(later());
	const version = input.schemaVersion;
	if (version !== undefined) {
		if (version.column === undefined) {
			invalid(
				`${plan.entity} has a schema version, but its Drizzle table has no "${version.name}" column to hold it: declare one (an integer).`,
			);
		}
		add(version.column);
	}
	const lacking = names.filter((name) => !existing.has(fold(name)));
	// A file may follow others that are not applied yet.
	if (!input.file && lacking.length > 0) {
		invalid(
			`The table "${input.table}" of ${plan.entity} has no column ${lacking.map((name) => `"${name}"`).join(", ")}, and no change of the plan adds it: give app.migrate({ lock }) the lock of the shape the table has, written before the entity changed, or add the column with a migration of your own. When it is of another entity over the same table, migrate that one first, with entities: ["<its name>"].`,
		);
	}
	return { statements, notes };
}

/** The rows of a query, whatever the driver gives. */
function rowsOf(result: unknown): Record<string, unknown>[] {
	if (Array.isArray(result)) return result;
	const rows = (result as { rows?: unknown } | undefined)?.rows;
	return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
}

/** A column of a row, which some drivers give as an array (`sqlite-proxy`). */
const cellOf = (row: unknown, name: string, position: number): unknown =>
	Array.isArray(row)
		? row[position]
		: (row as Record<string, unknown> | undefined)?.[name];

/** The SQL names of the columns `table` has in the database. */
async function existingColumns(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	postgres: boolean,
): Promise<string[]> {
	if (postgres) {
		const result = await db.execute(
			sql`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`,
		);
		return rowsOf(result).map((row) => String(cellOf(row, "column_name", 0)));
	}
	// `table_info` leaves out the generated columns, which `hidden` has as 2 and
	// 3; 1 is a hidden column of a virtual table.
	const result = await db.all(sql.raw(`PRAGMA table_xinfo(${quote(table)})`));
	return rowsOf(result)
		.filter((row) => Number(cellOf(row, "hidden", 6)) !== 1)
		.map((row) => String(cellOf(row, "name", 1)));
}

/** What has the name `name` in the database: an index or, on Postgres, any relation. */
async function indexNamed(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	name: string,
	postgres: boolean,
): Promise<NamedIndex | undefined> {
	const [found, ...others] = rowsOf(
		postgres
			? await db.execute(
					sql`SELECT t.relname AS "table", a.attname AS "column" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_index x ON x.indexrelid = c.oid LEFT JOIN pg_class t ON t.oid = x.indrelid LEFT JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey::int2[]) WHERE n.nspname = current_schema() AND c.relname = ${storedNameOf(name, postgres)}`,
				)
			: await db.all(
					sql`SELECT tbl_name AS "table" FROM sqlite_master WHERE type = 'index' AND lower(name) = lower(${name})`,
				),
	);
	if (found === undefined) return undefined;
	const columns = postgres
		? [found, ...others].map((row) => cellOf(row, "column", 1))
		: rowsOf(await db.all(sql.raw(`PRAGMA index_info(${quote(name)})`))).map(
				(row) => cellOf(row, "name", 2),
			);
	const table = cellOf(found, "table", 0);
	return {
		...(table == null ? {} : { table: String(table) }),
		columns: columns.filter((column) => column != null).map(String),
	};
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
 */
export function journalOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	turn: Turn,
): MigrationJournal {
	const postgres = typeof db.all !== "function";
	const table = quote(JOURNAL_TABLE);
	const column = (key: keyof typeof JOURNAL_COLUMNS) =>
		sql.raw(quote(JOURNAL_COLUMNS[key]));
	const run = (query: ReturnType<typeof sql>) =>
		shielded(JOURNAL_TABLE, "journal", () =>
			postgres ? db.execute(query) : db.run(query),
		);
	const rows = async (query: ReturnType<typeof sql>) =>
		rowsOf(
			await shielded(JOURNAL_TABLE, "journal", () =>
				postgres ? db.execute(query) : db.all(query),
			),
		);
	let ready: Promise<unknown> | undefined;
	const ensure = () => {
		ready ??= run(
			sql.raw(
				`CREATE TABLE IF NOT EXISTS ${table} (${Object.entries(JOURNAL_COLUMNS)
					.map(
						([key, name]) =>
							`${quote(name)} ${key === "position" ? "integer" : "text"} NOT NULL`,
					)
					.join(
						", ",
					)}, PRIMARY KEY (${quote(JOURNAL_COLUMNS.entity)}, ${quote(JOURNAL_COLUMNS.checksum)}))`,
			),
		).catch((error: unknown) => {
			ready = undefined;
			throw error;
		});
		return ready;
	};
	/** The checksum of the last plan recorded for `entity`. */
	const latestOf = async (entity: string): Promise<unknown> => {
		const found = await rows(
			sql`SELECT ${column("checksum")} AS checksum FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entity} ORDER BY ${column("position")} DESC LIMIT 1`,
		);
		return cellOf(found[0], "checksum", 0);
	};
	/**
	 * Runs `work` on the journal, in a turn. A journal made before may be gone,
	 * with the transaction it was made in: when `work` fails, it is made again.
	 */
	const using = <Result>(work: () => Promise<Result>) =>
		turn("share", async () => {
			const known = ready !== undefined;
			try {
				await ensure();
				return await work();
			} catch (error) {
				ready = undefined;
				if (!known) throw error;
				await ensure();
				return work();
			}
		});
	return Object.freeze({
		applied: (entity: string, checksum: string) =>
			using(async () => (await latestOf(entity)) === checksum),
		record: (entry: MigrationJournalEntry) =>
			using(async () => {
				if ((await latestOf(entry.entity)) === entry.checksum) return;
				// The last of its entity, also when it was recorded before another.
				await run(
					sql`INSERT INTO ${sql.raw(table)} (${column("entity")}, ${column("checksum")}, ${column("plan")}, ${column("appliedAt")}, ${column("position")}) VALUES (${entry.entity}, ${entry.checksum}, ${JSON.stringify(entry.plan)}, ${entry.appliedAt}, (SELECT COALESCE(MAX(${column("position")}), 0) + 1 FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entry.entity})) ON CONFLICT (${column("entity")}, ${column("checksum")}) DO UPDATE SET ${column("plan")} = excluded.${column("plan")}, ${column("appliedAt")} = excluded.${column("appliedAt")}, ${column("position")} = excluded.${column("position")}`,
				);
			}),
	});
}

/** drizzle-kit runs the statements of a migration file split by this line. */
const BREAKPOINT = "\n--> statement-breakpoint\n";

/**
 * The `migrate` of a provider with `migrations`: the DDL of the plan, run on
 * `db` (`"apply"`) or written to `file`, which gives `{ deferred: true }` so
 * `app.migrate` leaves the backfill for after the file is applied.
 *
 * One `app.migrate` calls `migrate` once per entity, so the file gathers the
 * plans of distinct entities, and a plan for an entity the run has seen
 * already is the next run: it starts the file over instead of adding to it.
 * It works in a `turn`, on a database that has a single connection.
 */
export function migrateOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
	turn: Turn,
): (
	context: RepositoryContext,
	plan: MigrationPlan,
) => Promise<MigrationResult> {
	let run = new Set<string>();
	let written = false;
	/** Those of this run, as a file holds indexes the database does not have yet. */
	let indexes = new Map<string, NamedIndex>();
	const { dialect } = settings;
	const migrate = async (
		context: RepositoryContext,
		plan: MigrationPlan,
	): Promise<MigrationResult> => {
		if (run.has(plan.entity)) {
			run = new Set();
			written = false;
			indexes = new Map();
		}
		run.add(plan.entity);
		const table = tableOf(settings, context);
		const columns = getTableColumns(table) as Record<string, Column>;
		const postgres = Object.values(columns).some((column) =>
			column.columnType.startsWith("Pg"),
		);
		const name = getTableName(table);
		const existing = await shielded(context.name, "migrate", () =>
			existingColumns(db, name, postgres),
		);
		if (existing.length === 0) {
			invalid(
				`The table "${name}" of ${plan.entity} does not exist: create it first (drizzle-kit, or a migration of your own).`,
			);
		}
		const schema = (context as { readonly schema?: unknown }).schema;
		for (const { key, change } of plan.changes) {
			if (change !== "unique-added" && change !== "unique-removed") continue;
			if (key === undefined || key.includes(".")) continue;
			for (const each of uniqueIndexesOf(
				name,
				key,
				context.scope?.key,
				namerOf(columns, dialect),
			).flatMap(({ names }) => names)) {
				if (indexes.has(foldOf(each, postgres))) continue;
				const index = await shielded(context.name, "migrate", () =>
					indexNamed(db, each, postgres),
				);
				if (index) indexes.set(foldOf(each, postgres), index);
			}
		}
		const { statements, notes } = migrationOf({
			table: name,
			postgres,
			dialect,
			indexes,
			file: migrations !== "apply",
			columns,
			existing,
			plan,
			...(context.scope === undefined ? {} : { scope: context.scope.key }),
			...(schema === undefined
				? {}
				: {
						schemaVersion: {
							column: versionPropertyOf(columns, settings.schemaVersionColumn),
							name: settings.schemaVersionColumn,
						},
					}),
		});
		if (migrations === "apply") {
			if (statements.length > 0)
				await apply(context.name, db, statements, postgres);
			return;
		}
		// Nothing to write: the table is up to date, the backfill can run.
		if (statements.length === 0) return;
		const comments = notes.map((note) => `-- ${plan.entity}: ${note}\n`);
		const text = `${comments.join("")}${statements.join(BREAKPOINT)}`;
		const { appendFile, mkdir, writeFile } = await import("node:fs/promises");
		const { dirname } = await import("node:path");
		await mkdir(dirname(migrations.file), { recursive: true });
		if (written)
			await appendFile(migrations.file, `${BREAKPOINT.trimStart()}${text}\n`);
		else await writeFile(migrations.file, `${text}\n`);
		written = true;
		return { deferred: true };
	};
	return (context, plan) => turn("alone", () => migrate(context, plan));
}
