import { InvalidRepositoryDeclaration } from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { type Column, getTableColumns, getTableName, sql } from "drizzle-orm";
import { driverFailure, shielded } from "./driver-error";
import {
	type DrizzleProviderOptions,
	type Settings,
	tableOf,
	versionPropertyOf,
} from "./provider";
import { SEQUENCES_TABLE, sequencesDdlOf } from "./sequences";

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

/** The input of `migrationOf`: one table as declared and as the database has it. */
interface MigrationInput {
	readonly table: string;
	readonly postgres: boolean;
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

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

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

/** The name of the unique index of a key within a scope: (scope column, column). */
export const scopedUniqueNameOf = (
	table: string,
	scope: string,
	column: string,
): string => `${table}_${scope}_${column}_unique`;

/** A default of a Drizzle column as an SQL literal, when it is a plain value. */
function literalOf(value: unknown, postgres: boolean): string | undefined {
	if (typeof value === "number" || typeof value === "bigint")
		return String(value);
	if (typeof value === "boolean")
		return postgres ? String(value) : value ? "1" : "0";
	if (value instanceof Date) return `'${value.toISOString()}'`;
	if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
	if (Array.isArray(value) || (typeof value === "object" && value !== null))
		return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
	return undefined;
}

/**
 * The definition of an added column: its SQL type, nullable unless it is
 * `notNull` with a plain `default` that fills the rows already stored.
 */
function definitionOf(column: Column, postgres: boolean): string {
	const type = column.getSQLType();
	const fill = column.hasDefault
		? literalOf(column.default, postgres)
		: undefined;
	if (fill === undefined) return type;
	return column.notNull
		? `${type} NOT NULL DEFAULT ${fill}`
		: `${type} DEFAULT ${fill}`;
}

/**
 * The DDL of the structural changes of `plan` on one table, against the
 * columns it has: an added key is an `ADD COLUMN` of its Drizzle column, a
 * renamed one a `RENAME COLUMN` from its previous key, a removed one a
 * `DROP COLUMN` only when `plan.destructive`, a new unique key a unique index
 * (and a removed one drops it, as an index or, on Postgres, a constraint),
 * and the schema version gets its column. The column of a renamed key is
 * found by the previous key as it is or in snake_case; when the table has
 * neither, the new column is added empty with a note in a file, and the
 * migration is refused when applied, since the values would be lost. What is applied already is
 * skipped, so it can run again. Nested keys live in JSON columns and other
 * changes (types, constraints) in the data: the upgrade on read and the
 * backfill handle them.
 */
function migrationOf(input: MigrationInput): Migration {
	const { columns, plan, postgres } = input;
	const table = quote(input.table);
	const existing = new Set(input.existing);
	const statements: string[] = [];
	/** Statements that need the columns the other changes add. */
	const afterwards: (() => string)[] = [];
	const notes: string[] = [];
	const skip = (change: string) =>
		notes.push(
			`${change} is left to the upgrade on read and the backfill, or a migration of your own.`,
		);
	const nameOf = (key: string) => columns[key]?.name ?? key;
	const add = (key: string) => {
		const column = columns[key];
		if (!column) {
			return invalid(
				`"${key}" was added to ${plan.entity}, but its Drizzle table has no column for it: declare the column first.`,
			);
		}
		if (existing.has(column.name)) return;
		statements.push(
			`ALTER TABLE ${table} ADD COLUMN ${quote(column.name)} ${definitionOf(column, postgres)};`,
		);
		existing.add(column.name);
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
				if (existing.has(to)) break;
				const candidates = [...new Set([from, snakeCaseOf(from)])];
				const source = candidates.find((name) => existing.has(name));
				if (source !== undefined) {
					statements.push(
						`ALTER TABLE ${table} RENAME COLUMN ${quote(source)} TO ${quote(to)};`,
					);
					existing.delete(source);
					existing.add(to);
					break;
				}
				const missing = candidates.map((name) => `"${name}"`).join(" or ");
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
				const name = nameOf(key);
				if (!plan.destructive) skip(`removed "${key}" (destructive)`);
				else if (existing.has(name)) {
					statements.push(`ALTER TABLE ${table} DROP COLUMN ${quote(name)};`);
					existing.delete(name);
				}
				break;
			}
			case "unique-added": {
				const name = nameOf(key);
				const scope = input.scope;
				if (scope !== undefined && key !== scope && key !== "id") {
					// Unique within the tenant: (scope, key), the id staying global.
					// After the other changes, which may add the column of the scope.
					const tenant = nameOf(scope);
					afterwards.push(() => {
						if (!columns[scope] || !existing.has(tenant)) {
							invalid(
								`${plan.entity} is scoped by "${scope}", but its table has no column "${tenant}": add it (and fill it) before the unique index of "${key}", see the README.`,
							);
						}
						return `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(scopedUniqueNameOf(input.table, tenant, name))} ON ${table} (${quote(tenant)}, ${quote(name)});`;
					});
					break;
				}
				statements.push(
					`CREATE UNIQUE INDEX IF NOT EXISTS ${quote(`${input.table}_${name}_unique`)} ON ${table} (${quote(name)});`,
				);
				break;
			}
			case "unique-removed": {
				// drizzle-kit declares `.unique()` as a constraint on Postgres.
				const dropped = [`${input.table}_${nameOf(key)}_unique`];
				if (input.scope !== undefined)
					dropped.push(
						scopedUniqueNameOf(input.table, nameOf(input.scope), nameOf(key)),
					);
				for (const each of dropped) {
					const name = quote(each);
					if (postgres)
						statements.push(
							`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${name};`,
						);
					statements.push(`DROP INDEX IF EXISTS ${name};`);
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
	return { statements, notes };
}

/** The rows of a query, whatever the driver gives. */
function rowsOf(result: unknown): Record<string, unknown>[] {
	if (Array.isArray(result)) return result;
	const rows = (result as { rows?: unknown } | undefined)?.rows;
	return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
}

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
		return rowsOf(result).map((row) => String(row.column_name));
	}
	const result = await db.all(sql.raw(`PRAGMA table_info(${quote(table)})`));
	return rowsOf(result).map((row) => String(row.name));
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
		await ensure();
		const found = await rows(
			sql`SELECT ${column("checksum")} AS checksum FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entity} ORDER BY ${column("position")} DESC LIMIT 1`,
		);
		return (found[0] as { checksum?: unknown } | undefined)?.checksum;
	};
	return Object.freeze({
		async applied(entity: string, checksum: string) {
			return (await latestOf(entity)) === checksum;
		},
		async record(entry: MigrationJournalEntry) {
			if ((await latestOf(entry.entity)) === entry.checksum) return;
			// The last of its entity, also when it was recorded before another.
			await run(
				sql`INSERT INTO ${sql.raw(table)} (${column("entity")}, ${column("checksum")}, ${column("plan")}, ${column("appliedAt")}, ${column("position")}) VALUES (${entry.entity}, ${entry.checksum}, ${JSON.stringify(entry.plan)}, ${entry.appliedAt}, (SELECT COALESCE(MAX(${column("position")}), 0) + 1 FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entry.entity})) ON CONFLICT (${column("entity")}, ${column("checksum")}) DO UPDATE SET ${column("plan")} = excluded.${column("plan")}, ${column("appliedAt")} = excluded.${column("appliedAt")}, ${column("position")} = excluded.${column("position")}`,
			);
		},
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
 */
export function migrateOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
): (
	context: RepositoryContext,
	plan: MigrationPlan,
) => Promise<MigrationResult> {
	let run = new Set<string>();
	let written = false;
	return async (context, plan) => {
		if (run.has(plan.entity)) {
			run = new Set();
			written = false;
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
		const { statements: changes, notes } = migrationOf({
			table: name,
			postgres,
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
		// The counters of its sequences, when the database has no table for them.
		const uncounted =
			context.sequences !== undefined &&
			(
				await shielded(context.name, "migrate", () =>
					existingColumns(db, SEQUENCES_TABLE, postgres),
				)
			).length === 0;
		const statements = uncounted
			? [sequencesDdlOf(postgres), ...changes]
			: changes;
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
}
