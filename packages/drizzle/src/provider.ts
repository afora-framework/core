import {
	Exception,
	InvalidRepositoryCursor,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	type RepositoryQuery,
	RepositoryUniqueViolation,
	TenantMismatch,
} from "@afora/core";
import type {
	IRepositoryProvider,
	ProviderSearch,
	QueryOperator,
	RangeBound,
	RangeCondition,
	RepositoryContext,
	RepositoryData,
	TextCondition,
} from "@afora/core/adapters";
import {
	exactSumOf,
	orderKindOf,
	type ParsedWhere,
	parseWhere,
	prefixRangeOf,
	sequenceCounterOf,
	sequenceNumberOf,
} from "@afora/core/adapters";
import {
	and,
	type Column,
	entityKind,
	eq,
	getTableColumns,
	getTableName,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	not,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { MySqlDatabase } from "drizzle-orm/mysql-core";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { aggregateStatementOf } from "./aggregate";
import {
	columnNameOf,
	type DdlDialect,
	declaredIndexesOf,
} from "./create-table";
import { dialectOfColumns, dialectOfDb, type SqlDialect } from "./dialect";
import { SORTED_WHOLE } from "./dialect/mysql";
import { postgresDialect } from "./dialect/postgres";
import { driverFailure, isOutOfRange, shielded } from "./driver-error";
import {
	assertFilled,
	type CopiesInClear,
	copiesInClearOf,
	type DeclaredText,
	declaredTextOf,
	type FillOptions,
	type FoldedColumns,
	fillFolded,
	foldedColumnsOf,
	foldedNameOf,
	type KeptColumn,
	keptColumnsOf,
	withKept,
} from "./folded";
import { countedBy, countOf, firstOfEach, type QueryGroup } from "./group";
import { type JsonReader, jsonReaderOf } from "./json-column";
import { lazyTransactions, type Transaction } from "./lazy-transaction";
import {
	type LanguageField,
	languageConditionOf,
	languageFieldOf,
} from "./localized";
import { manyWrittenBy, OutsideBounds, PAST_LIMIT } from "./many";
import { evolutionOf, missingColumnsOf, snakeCaseOf } from "./migrate";
import {
	altered,
	assertFits,
	assertMysqlDeclaration,
	mysqlChecksOf,
	refuseValue,
} from "./mysql-checks";
import {
	againOnDeadlock,
	inOneTransaction,
	inSavepoint,
	isMysqlTransaction,
	mysqlConnection,
} from "./mysql-connection";
import type { MysqlServer } from "./mysql-session";
import {
	incrementLocked,
	type LockedRow,
	nextNumber,
	patchLocked,
	writeLocked,
} from "./mysql-writes";
import { distinctUniqueNameOf, uniqueNameOf } from "./names";
import {
	hasEnded,
	type OpenNested,
	openNested,
	runNested,
} from "./open-nested";
import { type Activity, ownWait } from "./own-wait";
import { absentConditionsOf, patchChangesOf } from "./patch";
import {
	innermost,
	openPlace,
	type Place,
	placeNow,
	runIn,
	tellsPlaces,
} from "./place";
import { scopeOfTable, textOfTable } from "./scope-registry";
import { drizzleSequencesTable, SEQUENCES_TABLE } from "./sequences";
import { type Turn, type Turns, turnsOf, turnsOfClient } from "./turns";
import { searchObjectsOf, searchStatementOf } from "./words";

/**
 * The Drizzle databases the provider supports: SQLite (any driver), Postgres
 * (any driver) and, for MySQL and MariaDB, a mysql2 pool.
 */
// biome-ignore-start lint/suspicious/noExplicitAny: the generics of Drizzle databases are driver specific
export type DrizzleDatabase =
	| BaseSQLiteDatabase<any, any, any, any>
	| PgDatabase<any, any, any>
	| MySqlDatabase<any, any, any, any>;
// biome-ignore-end lint/suspicious/noExplicitAny: see above

/** A Drizzle table of any dialect. */
// biome-ignore lint/suspicious/noExplicitAny: tables are checked at runtime
export type DrizzleTable = any;

export interface DrizzleProviderOptions {
	/** The Drizzle database, or a transaction of it. */
	readonly db: DrizzleDatabase;
	/**
	 * The table of each repository: keyed by the name of the repository
	 * (`UserRepository`) or, failing that, by the name of the entity (`User`).
	 * Both come from the `name` option of `entityOf` when it has one, and from
	 * the name of the class otherwise, which a minifier changes. The table of
	 * the counters of sequences (`drizzleSequencesTable`) goes here too, as
	 * `afora_sequences`; without it the provider uses the one of that name.
	 */
	readonly tables: Readonly<Record<string, DrizzleTable>>;
	/**
	 * For the tables written by hand, the keys whose folded text they keep in a
	 * column `<column>_folded`, by the key of `tables`: `{ User: ["name"] }`.
	 * Every write sets those columns, and no other column by such a name is
	 * touched. A table of `drizzleTableOf` takes its own option `text` instead.
	 *
	 * @experimental
	 */
	readonly text?: Readonly<Record<string, readonly string[]>>;
	/**
	 * Opt in to `migrate(context, plan)`, which `app.migrate` calls with the
	 * structural changes of an entity: `"apply"` runs the DDL on `db`,
	 * `{ file }` writes it to a drizzle-kit compatible SQL migration file
	 * instead. Without it the provider has no `migrate` and never changes the
	 * schema. With `"apply"` the provider also has a `journal` of the plans
	 * applied, in a table of its own (`afora_migrations`), so `app.migrate`
	 * applies each plan once.
	 */
	readonly migrations?: "apply" | { readonly file: string };
	/**
	 * With `migrations`, `migrate` also creates the table of an entity when
	 * the database lacks it, as `tables` declares it: columns, primary key,
	 * unique keys, foreign keys and indexes, on the database or in the file. A
	 * table that exists is never dropped, recreated or compared. `false` by
	 * default: a missing table is then an error.
	 */
	readonly createTables?: boolean;
	/**
	 * The column holding the schema version of each row (the `$v` key of
	 * `context.schema`), by its SQL name or its key in the Drizzle table.
	 * Defaults to `schema_version`; used when the table has it.
	 */
	readonly schemaVersionColumn?: string;
	/**
	 * When a transaction of an asynchronous driver takes its connection:
	 * `"lazy"`, the default, at its first operation, so work that comes before
	 * it holds none and a transaction without an operation is never sent;
	 * `"eager"` before anything runs. Either way it holds the connection until
	 * it ends. A synchronous SQLite driver has one connection, and its
	 * transactions begin at once whatever this says.
	 */
	readonly transactions?: "lazy" | "eager";
}

/** What the scopes of one provider share. */
export interface Settings {
	readonly tables: DrizzleProviderOptions["tables"];
	readonly schemaVersionColumn: string;
	readonly mappings: WeakMap<object, Mapping>;
	/** How the JSON columns of Postgres are read. */
	readonly json: JsonReader;
	/** The dialect of the database, which names the columns. */
	readonly dialect: DdlDialect;
	/** The server of a MySQL database, once its session was checked. */
	readonly server: MysqlServer;
	/** The keys whose folded text the tables written by hand keep. */
	readonly text: DeclaredText;
	/** The keys of each table whose rows were all found with their folded text. */
	readonly filled: WeakMap<object, Set<string>>;
}

/** The default column of the schema version. */
const SCHEMA_VERSION_COLUMN = "schema_version";

/** The data key of the schema version, on any version of `@afora/core`. */
const schemaKeyOf = (context: RepositoryContext): string =>
	(context as { readonly schema?: { readonly key: string } }).schema?.key ??
	"$v";

/** The query builders shared by a database and its transactions. */
// biome-ignore lint/suspicious/noExplicitAny: dialect specific builders
type Executor = any;

const SOURCE = "drizzle";
/** Beyond any table, for the `OFFSET` that SQLite only accepts after a `LIMIT`. */
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: SOURCE,
		details: { reason },
	});
}

function badQuery(reason: string): never {
	throw new InvalidRepositoryQuery({ source: SOURCE, details: { reason } });
}

/** Refuses the `after` of `findCursor`, as the repository does. */
function badCursor(source: string, cause?: unknown): never {
	const reason = "The cursor holds a value that is not of its key.";
	throw new InvalidRepositoryCursor({
		source,
		details: {
			reason,
			issues: [
				{ code: "invalid_value", path: ["after"], message: reason, source },
			],
		},
		...(cause === undefined ? {} : { cause }),
	});
}

/** Whether Postgres refused a value of a statement: the class 22, data exception. */
const isValueRefused = (error: unknown): boolean =>
	causesOf(error).some(({ code }) => /^22[0-9A-Z]{3}$/.test(code));

/**
 * A query with the `after` of `findCursor`, the declared `index` that serves
 * it, and the `now` and `withExpired` of an entity that expires, on any
 * version of `@afora/core`. The index changes nothing: the database picks its
 * own SQL index for the `WHERE` and `ORDER BY`.
 */
type KeysetQuery = RepositoryQuery & {
	readonly after?: readonly unknown[];
	readonly index?: string;
	readonly group?: QueryGroup;
	readonly now?: string;
	readonly withExpired?: boolean;
	readonly search?: ProviderSearch;
	readonly lock?: true;
	readonly [HELD_ROW]?: boolean;
};

/** The key holding the expiry of the entities of `context`, on any version of `@afora/core`. */
const expiryKeyOf = (context: RepositoryContext): string | undefined =>
	(context as { readonly expiry?: { readonly key: string } }).expiry?.key;

/**
 * The provider of `drizzleProvider`: it runs transactions, reads by cursor
 * and by group,
 * honors expected versions, increments and patches atomically, leaves expired
 * records out, gives the ids the database assigns (`Serial`), numbers sequences
 * and holds a row for a read with `lock`.
 */
export type DrizzleProvider = IRepositoryProvider & {
	readonly capabilities: {
		readonly transactions: true;
		readonly keyset: true;
		readonly groups: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly patch: true;
		readonly expiry: true;
		readonly generatedIds: true;
		readonly scopes: true;
		readonly sequences: true;
		/** Queries and indexes over one language of a localized field. */
		readonly localized: true;
		/** The operators of `where` it serves. */
		readonly operators: readonly QueryOperator[];
		/** Not on an asynchronous SQLite driver (libsql), nor on one that runs no transaction (`neon-http`). */
		readonly locks: boolean;
		readonly many: boolean;
	};
	/**
	 * Writes the folded text of the rows of `context` that lack it, or have
	 * that of another value, and gives how many they are; with `apply` as
	 * `false` it only counts them. `undefined` for a table that keeps none.
	 * `app.migrate` calls it.
	 *
	 * @experimental
	 */
	fillText(
		context: RepositoryContext,
		options?: FillOptions,
	): Promise<number | undefined>;
	/**
	 * What finds, among the rows of some ids, those whose folded text or words
	 * of an encrypted key are still in the table, from before it was encrypted,
	 * and sets them to null with `apply`. `undefined` for a table with none.
	 * `app.migrate` calls it.
	 *
	 * @internal
	 */
	copiesInClear(
		context: RepositoryContext,
		options: { readonly keys: readonly string[] },
	): Promise<CopiesInClear | undefined>;
};

/**
 * The key of `app.migrate` for a row it reads to write, as `@afora/core` names
 * it: in the query of a `findOne` with `lock`, and in the options of the
 * `transaction` it is read in.
 */
const HELD_ROW: unique symbol = Symbol.for("afora.repository.heldRow") as never;

/** The sessions of Drizzle over a driver that runs no transaction. */
const WITHOUT_TRANSACTIONS = new Set<unknown>([
	"NeonHttpSession",
	"PgRemoteSession",
	"PrismaPgSession",
	"PrismaSQLiteSession",
	"SQLiteD1Session",
	"SQLiteDOSession",
	"XataHttpSession",
]);

/**
 * Whether a transaction of `db` can hold a row it read: by `FOR UPDATE` on
 * Postgres, and on a synchronous SQLite driver as transactions run one at a
 * time, which an asynchronous one does not say it does.
 */
function holdsRows(db: Executor): boolean {
	return db.resultKind !== "async" && runsTransactions(db);
}

/** Whether `db` runs a transaction, as a write in more than one statement needs. */
function runsTransactions(db: Executor): boolean {
	const session = db.session?.constructor;
	return !WITHOUT_TRANSACTIONS.has(session?.[entityKind]);
}

const OPERATORS: readonly QueryOperator[] = Object.freeze([
	"gt",
	"gte",
	"lt",
	"lte",
	"not",
	"or",
	"startsWith",
	"contains",
]);

const capabilitiesOf = (db: Executor): DrizzleProvider["capabilities"] =>
	Object.freeze({
		transactions: true,
		keyset: true,
		groups: true,
		versioning: true,
		atomic: true,
		patch: true,
		aggregates: true,
		search: dialectOfDb(db).hasSearch,
		expiry: true,
		generatedIds: true,
		scopes: true,
		sequences: true,
		localized: true,
		operators: OPERATORS,
		locks: holdsRows(db),
		many: runsTransactions(db),
	});

export interface Mapping {
	readonly entity: object;
	readonly table: DrizzleTable;
	/** The columns by data key: the key of the Drizzle table, but the schema version column under the schema key (`$v`). */
	readonly columns: Readonly<Record<string, Column>>;
	/** The key of the Drizzle table of each data key. */
	readonly property: Readonly<Record<string, string>>;
	/** The columns of folded text, by the data key they are of: written, never read nor given. */
	readonly folded: FoldedColumns;
	/** Those and the ones of the words of its search, for the writes. */
	readonly kept: readonly KeptColumn[];
	/** The data key of the schema version, mapped to its column when the table has one. */
	readonly schemaKey: string;
	/** The dialect of the table. */
	readonly dialect: SqlDialect;
	/** The server of a MySQL database. */
	readonly server: MysqlServer;
	/** What a read selects, by data key. */
	readonly selection: Readonly<Record<string, Column | SQL>>;
}

/** What a read of one table selects, by data key. */
const selectionOf = (
	columns: Readonly<Record<string, Column>>,
	own: SqlDialect,
	{ json, dialect }: Settings,
): Record<string, Column | SQL> =>
	Object.fromEntries(
		Object.entries(columns).map(([key, column]) => [
			key,
			own.selection(column, dialect, json),
		]),
	);

/**
 * The declared name of an entity (`recordName`, from the `name` option of
 * `entityOf`), which a bundler does not rename; the name of the class on a
 * version of `@afora/core` without it.
 */
export function entityNameOf(entity: object): string {
	const { recordName, name } = entity as {
		readonly recordName?: unknown;
		readonly name: string;
	};
	return typeof recordName === "string" ? recordName : name;
}

/** The Drizzle table of the repository of `context`. */
export function tableOf(
	settings: Settings,
	context: RepositoryContext,
): DrizzleTable {
	const entity = entityNameOf(context.entity);
	const table = settings.tables[context.name] ?? settings.tables[entity];
	if (!table) {
		return invalid(
			`No Drizzle table for "${context.name}" (or the entity "${entity}"). Tables are found by name: declare it with entityOf(blueprint, { name }) when the code is minified.`,
		);
	}
	return table;
}

/** The key of the Drizzle table holding the schema version: by SQL name or key. */
export function versionPropertyOf(
	columns: Readonly<Record<string, Column>>,
	name: string,
): string | undefined {
	if (columns[name]) return name;
	return Object.entries(columns).find(
		([, column]) => column.name === name,
	)?.[0];
}

/** Whether `column` is unique by itself: a column, an index or a constraint on it alone. */
function uniqueAlone(mapping: Mapping, column: Column): boolean {
	if (column.isUnique) return true;
	const config = mapping.dialect.tableConfig(mapping.table) as unknown as {
		indexes: { config: { unique?: boolean; columns: unknown[] } }[];
		uniqueConstraints: { columns: { name: string }[] }[];
	};
	const alone = (columns: unknown[]) =>
		columns.length === 1 &&
		(columns[0] as { name?: string }).name === column.name;
	return (
		config.indexes.some(
			(index) => index.config.unique && alone(index.config.columns),
		) ||
		config.uniqueConstraints.some((constraint) => alone(constraint.columns))
	);
}

/** Verified declarations of a scoped repository over a table, by `scope|unique keys`. */
const verified = new WeakMap<object, Set<string>>();

/**
 * Refuses a scoped repository over a table that cannot hold it: a unique key
 * that is unique alone (it would hold across tenants), a tenant column that
 * compares loosely (`citext`), or a table derived for another scope.
 */
function checkScope(context: RepositoryContext, mapping: Mapping): void {
	const scope = context.scope?.key;
	if (scope === undefined) return;
	const label = `${scope}|${context.unique.join(",")}`;
	const done = verified.get(mapping) ?? new Set<string>();
	if (done.has(label)) return;
	const tenant = mapping.columns[scope];
	if (!tenant)
		invalid(
			`The table of "${context.name}" has no column for its scope "${scope}".`,
		);
	if (/citext/i.test(tenant.getSQLType()))
		invalid(
			`The column of the scope "${scope}" of "${context.name}" compares without regard to case (citext): the tenant must compare exactly.`,
		);
	const derived = scopeOfTable.get(mapping.table);
	// Only a unique key makes the scope of the table matter: without one, any key
	// of the table may stand for a tenant.
	if (
		derived !== undefined &&
		derived !== scope &&
		context.unique.some((key) => key !== "id" && key !== scope)
	)
		invalid(
			`The table of "${context.name}" was derived for the scope "${derived}", not "${scope}".`,
		);
	for (const key of context.unique) {
		const column = mapping.columns[key];
		if (key === "id" || key === scope || !column) continue;
		if (uniqueAlone(mapping, column))
			invalid(
				`"${key}" is unique in the whole table of "${context.name}", not within a tenant: declare its unique index on ("${scope}", "${key}"), see the README.`,
			);
	}
	done.add(label);
	verified.set(mapping, done);
}

/** The mapping of the table of `context`, refused when it cannot hold its scope. */
export function mappingOf(
	settings: Settings,
	context: RepositoryContext,
): Mapping {
	const mapping = mappingOfTable(settings, context);
	checkScope(context, mapping);
	return mapping;
}

function mappingOfTable(
	settings: Settings,
	context: RepositoryContext,
): Mapping {
	const table = tableOf(settings, context);
	const schemaKey = schemaKeyOf(context);
	const cached = settings.mappings.get(table);
	if (cached?.schemaKey === schemaKey && cached.entity === context.entity)
		return cached;
	const declared = getTableColumns(table) as Record<string, Column>;
	if (!declared.id)
		invalid(`The table of "${context.name}" has no "id" column.`);
	const version = versionPropertyOf(declared, settings.schemaVersionColumn);
	const columns: Record<string, Column> = {};
	const property: Record<string, string> = {};
	const folded = foldedColumnsOf(table, context.entity, declared, settings);
	const kept = keptColumnsOf(table, declared, folded);
	const beside = new Set(kept.map(({ property }) => property));
	// The generated columns of the rows to fill are neither read nor written.
	for (const property of textOfTable.get(table)?.pending ?? [])
		beside.add(property);
	for (const [key, column] of Object.entries(declared)) {
		if (beside.has(key)) continue;
		const dataKey = key === version ? schemaKey : key;
		columns[dataKey] = column;
		property[dataKey] = key;
	}
	const dialect = dialectOfColumns(Object.values(declared));
	const mapping: Mapping = {
		entity: context.entity,
		table,
		columns,
		property,
		folded,
		kept,
		schemaKey,
		dialect,
		server: settings.server,
		selection: selectionOf(columns, dialect, settings),
	};
	settings.mappings.set(table, mapping);
	return mapping;
}

function columnOf(mapping: Mapping, key: string): Column {
	const column = Object.hasOwn(mapping.columns, key)
		? mapping.columns[key]
		: undefined;
	return column ?? badQuery(`"${key}" is not a column of the table.`);
}

/** The language of a localized field `key` reads, if it reads one. */
const languageOf = (
	mapping: Mapping,
	context: RepositoryContext,
	key: string,
): LanguageField | undefined =>
	languageFieldOf(context, mapping.columns, mapping.dialect, key, badQuery);

/** What a read of the column of `key` selects. */
const selected = (mapping: Mapping, key: string): Column | SQL =>
	(Object.hasOwn(mapping.selection, key)
		? mapping.selection[key]
		: undefined) ?? columnOf(mapping, key);

const isMissing = (value: unknown): value is null | undefined =>
	value === undefined || value === null;

/** A stored value to what the column takes. */
function toColumn(column: Column, value: unknown): unknown {
	if (isMissing(value)) return null;
	if (column.dataType === "date" && typeof value === "string")
		return new Date(value);
	// A column of text holds a date and time as `fromColumn` gives it.
	if (value instanceof Date && column.dataType !== "date")
		return value.toISOString();
	return value;
}

/** What the column gives to a stored value. */
function fromColumn(value: unknown): unknown {
	return value instanceof Date ? value.toISOString() : value;
}

function dataOf(
	mapping: Mapping,
	data: RepositoryData,
): Record<string, unknown> {
	for (const key of Object.keys(data)) {
		if (data[key] === undefined || key in mapping.columns) continue;
		if (key === mapping.schemaKey)
			invalid(
				`"${key}", the schema version, has no column in the table: add one named "${SCHEMA_VERSION_COLUMN}" (or the schemaVersionColumn option).`,
			);
		invalid(`"${key}" has no column in the table.`);
	}
	const row: Record<string, unknown> = {};
	for (const [key, column] of Object.entries(mapping.columns))
		row[mapping.property[key] as string] = toColumn(column, data[key]);
	return withKept(row, mapping.kept, data);
}

/**
 * The id the database assigned, as a number when it is one without losing
 * precision: a `bigint`, or the text some drivers give a `bigserial`.
 * Beyond `Number.MAX_SAFE_INTEGER` it stays text, which the entity refuses
 * (`UnsupportedIdentity`) rather than store an id rounded to another.
 */
function assignedIdOf(value: unknown): unknown {
	const text =
		typeof value === "bigint"
			? String(value)
			: typeof value === "string" && /^[0-9]+$/.test(value)
				? value
				: undefined;
	if (text === undefined) return value;
	const number = Number(text);
	return Number.isSafeInteger(number) ? number : text;
}

function dataFromRow(row: Record<string, unknown>): RepositoryData {
	const data: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(row)) {
		if (!isMissing(value)) data[key] = fromColumn(value);
	}
	return data;
}

const isIn = (condition: unknown): condition is { in: readonly unknown[] } =>
	typeof condition === "object" &&
	condition !== null &&
	!Array.isArray(condition) &&
	Object.keys(condition).length === 1 &&
	Array.isArray((condition as { in?: unknown }).in);

/** The position of `value` on `column` in an order: a missing value ties with a missing one. */
function equality(column: Column, value: unknown): SQL {
	if (isMissing(value)) return isNull(column);
	return canHold(column, value)
		? eq(column, toColumn(column, value))
		: sql`1 = 0`;
}

/**
 * The bits of the integer columns of Postgres, which refuses a query with a
 * number out of their range. By the kind of column: a custom one over an
 * integer may store another number than the one it is given.
 */
const INTEGER_BITS: Readonly<Record<string, number>> = {
	PgSmallInt: 16,
	PgSmallSerial: 16,
	PgInteger: 32,
	PgSerial: 32,
	PgBigInt53: 64,
	PgBigInt64: 64,
	PgBigSerial53: 64,
	PgBigSerial64: 64,
};

/**
 * Whether a row can hold `value` in `column`: not a number out of the range of
 * its integer type nor, on MySQL, a value of another kind.
 */
function canHold(column: Column, value: unknown): boolean {
	const { bindable } = dialectOfColumns([column]);
	if (bindable !== undefined) return bindable(column, value);
	const bits = INTEGER_BITS[column.columnType];
	if (
		bits === undefined ||
		(typeof value !== "number" && typeof value !== "bigint")
	)
		return true;
	const limit = 2 ** (bits - 1);
	return value >= -limit && value < limit;
}

/** Whether `value` has a fraction and `column` holds integers, which Postgres refuses to compare. */
const isBetweenIntegers = (column: Column, value: unknown): value is number =>
	typeof value === "number" &&
	!Number.isInteger(value) &&
	INTEGER_BITS[column.columnType] !== undefined;

/** The row of `id`: none when the column cannot hold it. */
const isRow = (column: Column, id: string | number): SQL =>
	canHold(column, id) ? eq(column, id) : sql`1 = 0`;

function conditionOf(
	mapping: Mapping,
	column: Column,
	condition: unknown,
): SQL {
	const { equalJson } = mapping.dialect;
	// A missing value (`undefined` or `null`), also inside `in`, matches no row,
	// and neither does one the column cannot hold.
	const held = (value: unknown) =>
		!isMissing(value) &&
		canHold(column, value) &&
		!isBetweenIntegers(column, value);
	const { bytes } = mapping.dialect;
	const equals = (value: unknown): SQL => {
		if (equalJson !== undefined && column.dataType === "json")
			return equalJson(column, value, mapping.server.mariadb);
		// Where the collation may take texts that differ for the same.
		return bytes === undefined
			? eq(column, toColumn(column, value))
			: exactly(mapping, column, toColumn(column, value));
	};
	if (!isIn(condition)) return held(condition) ? equals(condition) : sql`1 = 0`;
	const given = condition.in.filter(held);
	if (equalJson !== undefined && column.dataType === "json")
		return or(sql`1 = 0`, ...given.map(equals)) as SQL;
	const present = given.map((value) => toColumn(column, value));
	if (present.length === 0) return sql`1 = 0`;
	const among = inArray(column, present);
	if (
		bytes === undefined ||
		column.getSQLType() === "uuid" ||
		!mapping.dialect.comparesText(column)
	)
		return among;
	// The plain one first, which an index of the column serves.
	return and(among, inArray(bytes(column), present)) as SQL;
}

/**
 * Whether `value` is of the type the column holds, in its range. A SQL engine may coerce
 * (`"1"` equals the integer 1), so the tenant of a call is compared as
 * itself or not at all.
 */
function fits(column: Column, value: unknown): boolean {
	const { bindable } = dialectOfColumns([column]);
	if (bindable !== undefined) return bindable(column, value);
	if (column.dataType === "string") return typeof value === "string";
	if (column.dataType === "number" || column.dataType === "bigint")
		return (
			typeof value === "number" &&
			Number.isFinite(value) &&
			canHold(column, value)
		);
	return true;
}

/** A condition on the key of a scope, keeping only the values of the type of its column. */
function strictly(column: Column, condition: unknown): unknown {
	if (isIn(condition))
		return {
			in: condition.in.filter(
				(value) => isMissing(value) || fits(column, value),
			),
		};
	return isMissing(condition) || fits(column, condition) ? condition : null;
}

/**
 * The condition on the key of a scope: its values compared byte for byte
 * (see `exactly`), so that a column that compares loosely does not match
 * the rows of another tenant.
 */
function scopeConditionOf(
	mapping: Mapping,
	column: Column,
	condition: unknown,
): SQL {
	// A missing value, also inside `in`, matches no row, as in `conditionOf`.
	const given = (isIn(condition) ? condition.in : [condition]).filter(
		(value) => !isMissing(value),
	);
	return given.length === 0
		? sql`1 = 0`
		: (or(...given.map((value) => exactly(mapping, column, value))) as SQL);
}

/** What an end of a range compares with `value`. */
const SIDES = {
	lower: { open: ">", closed: ">=" },
	upper: { open: "<", closed: "<=" },
} as const;

/**
 * The rows whose value of `key` is inside `range`; one without a value never
 * is. Texts compare by code point whatever the column is: a uuid or a `citext`
 * is compared as its text, and on SQLite a `NOCASE` column byte for byte.
 */
function rangeOf(
	mapping: Mapping,
	{ entity }: RepositoryContext,
	key: string,
	range: RangeCondition,
): SQL {
	const column = columnOf(mapping, key);
	const text = orderKindOf(entity, key) === "text";
	const endOf = (side: "lower" | "upper", end: RangeBound): SQL => {
		let { value, inclusive } = end;
		if (isBetweenIntegers(column, value)) {
			value = side === "lower" ? Math.ceil(value) : Math.floor(value);
			inclusive = true;
		}
		const operator = SIDES[side][inclusive ? "closed" : "open"];
		if (!text) return compare(mapping, column, operator, value);
		return mapping.dialect.comparedText(
			column,
			operator,
			value,
			toColumn(column, value),
			() => compare(mapping, column, operator, value),
		);
	};
	return and(
		range.lower && endOf("lower", range.lower),
		range.upper && endOf("upper", range.upper),
	) as SQL;
}

/**
 * The rows whose value of `key` starts with a text, or holds it, by the folded
 * column of the key or, when `exact`, by its own. No pattern is written, so no
 * character of the text means another thing: the start is a range by code
 * point, which an index serves.
 */
function textOf(
	mapping: Mapping,
	context: RepositoryContext,
	key: string,
	{ match, exact, value }: TextCondition,
	searched: Set<string>,
): SQL {
	const { dialect, folded } = mapping;
	const own = columnOf(mapping, key);
	// A range of texts over dates would read the text as a date.
	if (dialect.holdsDates?.(own))
		badQuery(
			`"${key}" holds a date and time: compare it by gt, gte, lt and lte.`,
		);
	const kept = folded[key];
	if (!exact && kept !== undefined) searched.add(kept.property);
	if (exact && match === "startsWith")
		return rangeOf(mapping, context, key, prefixRangeOf(value));
	const column =
		(exact ? own : kept?.column) ??
		badQuery(
			`The table of "${context.name}" has no column "${foldedNameOf(own.name)}" for the folded text of "${key}": give the option text to drizzleTableOf or, for a table of your own, add the column and name the key in the option text of drizzleProvider.`,
		);
	if (match === "startsWith") {
		const { lower, upper } = prefixRangeOf(value);
		return and(
			lower && compare(mapping, column, ">=", lower.value),
			upper && compare(mapping, column, "<", upper.value),
		) as SQL;
	}
	return dialect.contains(dialect.asText(column), value);
}

/** Each of `conditions` in SQL: a row must meet them all. */
function conditionsOf(
	mapping: Mapping,
	context: RepositoryContext,
	conditions: ParsedWhere["all"],
	/** Given the properties of the columns of folded text they compare. */
	searched: Set<string>,
): SQL[] {
	return [...conditions].map(([key, condition]) => {
		const language = languageOf(mapping, context, key);
		if (language !== undefined) {
			return languageConditionOf(language, condition, () =>
				badQuery(`"${key}" keeps no folded text: compare it with exact.`),
			);
		}
		const column = columnOf(mapping, key);
		const matching = (values: unknown): SQL =>
			key === context.scope?.key
				? scopeConditionOf(mapping, column, strictly(column, values))
				: conditionOf(mapping, column, values);
		switch (condition.kind) {
			case "range":
				return rangeOf(mapping, context, key, condition);
			case "text":
				return textOf(mapping, context, key, condition, searched);
			case "nothing":
				return sql`1 = 0`;
			case "not":
				// A row without a value is not one that holds another.
				return and(
					isNotNull(column),
					not(matching({ in: condition.values })),
				) as SQL;
			case "in":
				return matching({ in: condition.values });
			default:
				return matching(condition.value);
		}
	});
}

/** The time of a call as the column of an expiry takes it. */
function instantOf(mapping: Mapping, column: Column, now: unknown): unknown {
	const stored = toColumn(column, now);
	if (mapping.dialect.bindable?.(column, stored) === false)
		badQuery("now is not a date the column of the expiry takes.");
	return stored;
}

function whereOf(
	mapping: Mapping,
	context: RepositoryContext,
	query: KeysetQuery = {},
	searched: Set<string> = new Set(),
): SQL | undefined {
	const { all, any } = parseWhere(context.entity, query.where);
	const parts: (SQL | undefined)[] = conditionsOf(
		mapping,
		context,
		all,
		searched,
	);
	if (any !== undefined) {
		// `false` first, for an `or` of no branch.
		const branches = any.map((branch) =>
			and(...conditionsOf(mapping, context, branch, searched)),
		);
		parts.push(or(sql`1 = 0`, ...branches));
	}
	const deleted = mapping.columns.deletedAt;
	if (deleted && query.withDeleted !== true) parts.push(isNull(deleted));
	const expiry = expiryKeyOf(context);
	if (expiry !== undefined && query.withExpired !== true) {
		// Alive while the date is missing or later than now; an ISO 8601 text
		// column compares as text, a timestamp column as a date.
		const column = columnOf(mapping, expiry);
		const now = query.now ?? new Date().toISOString();
		parts.push(or(isNull(column), gt(column, instantOf(mapping, column, now))));
	}
	return and(...parts);
}

/**
 * `column` equals the text `value`, and byte for byte: on Postgres as text in the
 * collation "C" (so `citext` and a nondeterministic collation compare
 * exactly), on SQLite in the binary collation (so `NOCASE` does). A uuid
 * column, a JSON one of Postgres and any other value are compared as `eq` does.
 */
function exactly(mapping: Mapping, column: Column, value: unknown): SQL {
	if (!fits(column, value)) return sql`1 = 0`;
	// A uuid is equal by value, whatever the case of its text.
	if (
		typeof value !== "string" ||
		column.getSQLType() === "uuid" ||
		!mapping.dialect.comparesText(column)
	)
		return eq(column, toColumn(column, value));
	// The plain equality first, which an index of the column serves.
	return and(
		eq(column, value),
		mapping.dialect.equalBytes(column, value),
	) as SQL;
}

/**
 * Refuses to order or group by `key` where the server would sort only the
 * start of its values, and so give another order.
 */
function assertSortsWhole(
	mapping: Mapping,
	context: RepositoryContext,
	key: string,
): void {
	if (!mapping.server.mariadb) return;
	const language = languageOf(mapping, context, key);
	const whole =
		language === undefined
			? mapping.dialect.sortsWhole?.(columnOf(mapping, key))
			: language.length() <= SORTED_WHOLE;
	if (whole === false)
		badQuery(
			`MariaDB sorts only the first 1024 bytes of a value: "${key}" may have more than ${SORTED_WHOLE} characters, so nothing is ordered or grouped by it. In a table of drizzleTableOf, a maxLength of 255 or less makes a column that is sorted.`,
		);
}

/**
 * Ascending puts missing values first and descending last, strings compare by
 * code point (`COLLATE "C"` on Postgres, the binary collation of SQLite) and
 * ties keep insertion order (`rowid` on SQLite; on Postgres, which has no
 * stable physical order, by id, which is insertion order for UUID v7 ids).
 *
 * On Postgres the id, which no row lacks, is ordered without saying where
 * missing values go: Postgres takes `NULLS FIRST` for another order than that
 * of an index (`orderedColumns` in table.ts, or the primary key), and sorts.
 */
function orderOf(
	mapping: Mapping,
	context: RepositoryContext,
	query: RepositoryQuery,
): SQL[] {
	const order: SQL[] = [];
	for (const { key, direction = "asc" } of query.orderBy ?? []) {
		assertSortsWhole(mapping, context, key);
		const collated =
			languageOf(mapping, context, key)?.value ??
			mapping.dialect.collated(columnOf(mapping, key));
		if (!mapping.dialect.placesNulls) {
			order.push(direction === "desc" ? sql`${collated} DESC` : collated);
			if (key === "id") return order;
			continue;
		}
		if (mapping.dialect.plainIdOrder && key === "id") {
			order.push(direction === "desc" ? sql`${collated} DESC` : collated);
			// No two rows share an id, so nothing after it changes the order.
			return order;
		}
		order.push(
			direction === "desc"
				? sql`${collated} DESC NULLS LAST`
				: sql`${collated} ASC NULLS FIRST`,
		);
	}
	order.push(mapping.dialect.tie(columnOf(mapping, "id")));
	return order;
}

/**
 * `column` compared with a value by `operator`, strings by code point as in
 * `orderOf`. Every value it holds is on one side of a number out of its range.
 */
function compare(
	mapping: Mapping,
	column: Column,
	operator: "=" | ">" | ">=" | "<" | "<=",
	value: unknown,
): SQL {
	if (!canHold(column, value)) {
		// A value of another kind is on no side of any.
		if (mapping.dialect.bindable !== undefined) return sql`1 = 0`;
		const beyond = value as number | bigint;
		return (operator.startsWith("<") ? beyond > 0 : beyond < 0)
			? isNotNull(column)
			: sql`1 = 0`;
	}
	const bound = sql.param(toColumn(column, value), column);
	return sql`${mapping.dialect.collated(column)} ${sql.raw(operator)} ${bound}`;
}

/**
 * The rows strictly after the position `query.after` in `query.orderBy`, one
 * value for each order: a row is after it when, for some order, it equals the
 * position on every order before and comes later on that one. A missing value
 * is first when ascending and last when descending, as `orderOf` sorts it.
 */
function keysetOf(
	context: RepositoryContext,
	mapping: Mapping,
	query: KeysetQuery,
): SQL | undefined {
	const { after, orderBy = [] } = query;
	if (after === undefined) return undefined;
	if (after.length !== orderBy.length)
		badQuery("Expected one value of after for each order.");
	const branches: (SQL | undefined)[] = [];
	const equal: SQL[] = [];
	orderBy.forEach(({ key, direction = "asc" }, index) => {
		const value = after[index];
		const language = languageOf(mapping, context, key);
		if (language !== undefined) {
			const bound = isMissing(value) ? undefined : language.bind(value);
			if (!isMissing(value) && bound === undefined) badCursor(context.name);
			const field = language.value;
			let next: SQL | undefined;
			if (bound !== undefined) {
				next =
					direction === "desc"
						? or(sql`${field} < ${bound}`, isNull(field))
						: sql`${field} > ${bound}`;
			} else if (direction === "asc") next = isNotNull(field);
			if (next) branches.push(and(...equal, next));
			equal.push(bound === undefined ? isNull(field) : eq(field, bound));
			return;
		}
		const column = columnOf(mapping, key);
		const bound = toColumn(column, value);
		const { bindable } = mapping.dialect;
		if (
			// A value of another kind than the column, which no row gave.
			(!isMissing(value) && bindable?.(column, value) === false) ||
			// A text no row can hold, so no row gave this position.
			(typeof bound === "string" && !mapping.dialect.holdsText(bound)) ||
			(bound instanceof Date && Number.isNaN(bound.getTime()))
		)
			badCursor(context.name);
		let later: SQL | undefined;
		if (direction === "desc") {
			// Missing values are last: nothing comes after one of them.
			later = isMissing(value)
				? undefined
				: or(compare(mapping, column, "<", value), isNull(column));
		} else {
			later = isMissing(value)
				? isNotNull(column)
				: compare(mapping, column, ">", value);
		}
		if (later) branches.push(and(...equal, later));
		// Where the order compares a text by its bytes, so does the tie.
		equal.push(
			bindable === undefined || isMissing(value)
				? equality(column, value)
				: compare(mapping, column, "=", value),
		);
	});
	return or(...branches) ?? sql`1 = 0`;
}

/** Walks the `cause` chain of a driver error for its message and Postgres detail. */
function causesOf(
	error: unknown,
): { message: string; detail: string; code: string }[] {
	const causes: { message: string; detail: string; code: string }[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 6 && current instanceof Error; depth++) {
		const fields = current as Error & { detail?: unknown; code?: unknown };
		causes.push({
			message: fields.message,
			detail: typeof fields.detail === "string" ? fields.detail : "",
			code: typeof fields.code === "string" ? fields.code : "",
		});
		current = current.cause;
	}
	return causes;
}

/**
 * The key a unique constraint error names, or `undefined` for any other
 * error. An index of a scoped table is (scope, key): the scope column is left
 * out, so the error names the plain key, whichever the driver reports first.
 * When the driver gives no columns, the name of the constraint does.
 */
export function violatedKey(
	error: unknown,
	mapping: Mapping,
	scope?: string,
	dialect?: DdlDialect,
): string | undefined {
	const unquoted = (column: string) => column.trim().replace(/^"|"$/g, "");
	// With `casing: "snake_case"` the database names `tenant_id` the key `tenantId`.
	const keyOf = (column: string) => {
		const entries = Object.entries(mapping.columns);
		return (
			entries.find(
				([, c]) => (dialect ? columnNameOf(c, dialect) : c.name) === column,
			)?.[0] ??
			entries.find(
				([key, c]) =>
					snakeCaseOf(c.name) === column || snakeCaseOf(key) === column,
			)?.[0] ??
			column
		);
	};
	const plain = (columns: readonly string[]) => {
		const keys = columns.map((column) => keyOf(unquoted(column)));
		return keys.find((key) => key !== scope) ?? keys[0];
	};
	const table = getTableName(mapping.table);
	// A mapping made by hand may come without a dialect.
	const duplicateIndex = mapping.dialect?.duplicateIndex;
	if (duplicateIndex !== undefined) {
		const { foldName, madeName } = mapping.dialect;
		// Only the message of the driver names the index: another may hold values.
		const name = causesOf(error)
			.map(duplicateIndex)
			.find((found) => found !== undefined);
		if (name === undefined) return undefined;
		const same = (other: string) => foldName(other) === foldName(name);
		if (same("primary")) return "id";
		const declared = dialect
			? declaredIndexesOf(mapping.table, dialect).find(
					(index) => index.unique && same(index.name),
				)
			: undefined;
		if (declared !== undefined)
			return plain(declared.columns.filter((column) => column !== null));
		const tenant = scope === undefined ? undefined : mapping.columns[scope];
		const named = Object.entries(mapping.columns).find(
			([key, column]) =>
				key !== scope &&
				[[column.name], ...(tenant ? [[tenant.name, column.name]] : [])].some(
					(columns) => same(madeName(uniqueNameOf(table, columns))),
				),
		);
		return named?.[0] ?? "id";
	}
	for (const { message, detail, code } of causesOf(error)) {
		const sqlite = /UNIQUE constraint failed: ([^\n]+)/.exec(message);
		if (sqlite?.[1])
			return plain(
				sqlite[1]
					.split(",")
					.map((part) => part.trim().split(".").pop() ?? part),
			);
		if (code === "23505" || /duplicate key value/.test(message)) {
			const postgres = /Key \((.+?)\)=/.exec(detail);
			if (postgres?.[1]) return plain(postgres[1].split(","));
			const named = /unique constraint "([^"]+)"/.exec(message)?.[1];
			if (named !== undefined) {
				for (const [key, column] of Object.entries(mapping.columns)) {
					if (key === scope) continue;
					const tenant = scope && mapping.columns[scope]?.name;
					const within = tenant ? [[tenant, column.name]] : [];
					const names = [[column.name], ...within].flatMap((columns) =>
						[columns, columns.map(snakeCaseOf)].flatMap((each) => [
							uniqueNameOf(table, each),
							distinctUniqueNameOf(table, each),
						]),
					);
					for (const name of [...names])
						names.push(name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
					if (names.some((name) => postgresDialect.storedName(name) === named))
						return key;
				}
			}
			return "id";
		}
	}
	return undefined;
}

/** Statements run one after another, each given the rows of the one before. */
// biome-ignore lint/suspicious/noExplicitAny: a query builder, and its rows
type Statements<Result> = Generator<any, Result, any[]>;

/** Runs `statements`, awaiting each one. */
async function inTurn<Result>(statements: Statements<Result>): Promise<Result> {
	let step = statements.next();
	while (!step.done) {
		let rows: unknown[];
		try {
			rows = await step.value;
		} catch (error) {
			step = statements.throw(error);
			continue;
		}
		step = statements.next(rows);
	}
	return step.value;
}

/** Runs `statements` on a synchronous driver, with nothing else in between. */
function atOnce<Result>(statements: Statements<Result>): Result {
	let step = statements.next();
	while (!step.done) step = statements.next(step.value.all());
	return step.value;
}

/** Whether `error` says the table of the counters does not exist. */
const lacksSequences = (error: unknown): boolean =>
	causesOf(error).some(
		({ message, code }) =>
			message.includes(SEQUENCES_TABLE) &&
			(code === "42P01" ||
				code === "ER_NO_SUCH_TABLE" ||
				/no such table|does not exist/.test(message)),
	);

/** Runs `work` in its turn, with the executor of the scope it runs in. */
type Guard = <Result>(
	work: (exec: Executor) => Promise<Result>,
) => Promise<Result>;

/** Said of a table, among its kept columns, whose FTS5 table was found. */
const SEARCHED = " search";

/** What `providerOver` gives. */
type Over = IRepositoryProvider &
	Pick<DrizzleProvider, "fillText" | "copiesInClear">;

/** One executor (a database or a transaction) as an `IRepositoryProvider`. */
function providerOver(
	settings: Settings,
	exec: Executor,
	hooks: {
		/** Runs an operation in its turn. */
		guard: Guard;
		/** Runs an insert that needs the connection of the scope for itself; `guard` where none does. */
		alone?: Guard;
		transaction: IRepositoryProvider["transaction"];
		/** Whether the operation that asks runs in a transaction. */
		inTransaction: () => boolean;
	},
): Over {
	const checks = dialectOfDb(exec).needsChecks
		? mysqlChecksOf(settings, settings.server, (context) =>
				mappingOf(settings, context),
			)
		: undefined;
	const select = async (
		context: RepositoryContext,
		query: KeysetQuery,
		one: boolean,
	): Promise<RepositoryData[]> => {
		const mapping = mappingOf(settings, context);
		const limit = one ? Math.min(query.limit ?? 1, 1) : query.limit;
		if (limit === 0 || query.group?.limit === 0) return [];
		if (query.search && !mapping.dialect.hasSearch)
			badQuery("search is not supported on MySQL.");
		const search =
			query.search && searchStatementOf(context.name, mapping, query.search);
		const searched = new Set<string>(search?.properties);
		const matching = and(
			whereOf(mapping, context, query, searched),
			keysetOf(context, mapping, query),
			search?.matching,
		);
		if (search !== undefined) await assertSearch(context, mapping);
		await assertFilled(
			settings.filled,
			exec,
			context,
			mapping,
			searched,
			hooks.inTransaction(),
		);
		const order =
			search === undefined
				? orderOf(mapping, context, query)
				: [search.order, mapping.dialect.collated(columnOf(mapping, "id"))];
		if (query.group) assertSortsWhole(mapping, context, query.group.key);
		if (query.group?.count) {
			const column = columnOf(mapping, query.group.key);
			const by = mapping.dialect.grouping?.(column) ?? column;
			const counted = (await exec
				.select(
					countedBy(
						by === column ? selected(mapping, query.group.key) : (by as SQL),
					),
				)
				.from(mapping.table)
				.where(matching)
				.groupBy(by)) as Record<string, unknown>[];
			return counted.map((row) => countOf(dataFromRow(row)));
		}
		const { group } = query;
		let builder = exec.select(mapping.selection).from(mapping.table);
		builder = builder
			.where(
				group?.limit === undefined
					? matching
					: firstOfEach(
							mapping.dialect,
							mapping.table,
							columnOf(mapping, "id"),
							columnOf(mapping, group.key),
							group.limit,
							matching,
							order,
						),
			)
			.orderBy(...order);
		if (limit !== undefined || query.offset)
			builder = builder.limit(limit ?? NO_LIMIT);
		if (query.offset) builder = builder.offset(query.offset);
		// The rest of the providers here run their transactions one at a time.
		// `app.migrate` lets the rows that refer to the one it holds be inserted.
		if (query.lock)
			builder = mapping.dialect.hold(
				builder,
				query[HELD_ROW] ? "no key update" : "update",
			);
		return ((await builder) as Record<string, unknown>[]).map(dataFromRow);
	};

	/**
	 * Refuses a search of a table whose words nothing indexes, once for each
	 * table: those of one no longer searched may be older than its values.
	 */
	const assertSearch = async (
		context: RepositoryContext,
		{ table, dialect }: Mapping,
	): Promise<void> => {
		const known = settings.filled.get(table) ?? new Set();
		if (known.has(SEARCHED)) return;
		const names = searchObjectsOf(table, dialect);
		const catalog = dialect.searchCatalog(names);
		const [found] = await exec
			.select({ total: sql<number>`count(*)` })
			.from(catalog.from)
			.where(catalog.where);
		if (Number(found?.total) < names.length) {
			throw new InvalidRepositoryQuery({
				source: context.name,
				details: {
					reason: `Nothing indexes the words of "${context.name}" in the database yet: run app.migrate({ mode: "apply" }) with migrations or createTables, which makes the ${dialect.searchNoun}.`,
				},
			});
		}
		if (!hooks.inTransaction()) settings.filled.set(table, known.add(SEARCHED));
	};

	/** Throws when another row holds a unique value of `data`. */
	function* uniqueChecks(
		exec: Executor,
		context: RepositoryContext,
		mapping: Mapping,
		data: RepositoryData,
		own: boolean,
	): Statements<void> {
		const id = columnOf(mapping, "id");
		const scope = context.scope?.key;
		for (const key of context.unique) {
			const value = data[key];
			if (isMissing(value) || !(key in mapping.columns)) continue;
			if (own && key === "id") continue;
			const column = columnOf(mapping, key);
			const others = own ? ne(id, data.id as string) : undefined;
			// In a scoped repository a key is unique within its tenant, except the id.
			const tenant =
				scope === undefined || key === "id" || key === scope
					? undefined
					: equality(columnOf(mapping, scope), data[scope]);
			const [found] = yield exec
				.select({ id })
				.from(mapping.table)
				.where(and(eq(column, toColumn(column, value)), others, tenant))
				.limit(1);
			if (found) {
				throw new RepositoryUniqueViolation({
					source: context.name,
					details: { key },
				});
			}
		}
	}

	const assertUnique = (
		context: RepositoryContext,
		mapping: Mapping,
		data: RepositoryData,
		own: boolean,
	): Promise<void> => inTurn(uniqueChecks(exec, context, mapping, data, own));

	/**
	 * The insert of an entity with sequences, over the transaction `tx`: the
	 * counters first, so that the transaction starts with a write (a SQLite
	 * one that reads first may not be let write) and two of the same counter
	 * wait for each other; then the row, with their numbers. Whatever fails
	 * undoes the counters too, so no number is lost.
	 */
	function* insertNumbered(
		tx: Executor,
		context: RepositoryContext,
		mapping: Mapping,
		data: RepositoryData,
	): Statements<{ id: string | number; sequences: Record<string, number> }> {
		const counters =
			settings.tables[SEQUENCES_TABLE] ??
			drizzleSequencesTable(mapping.dialect.name);
		const { schema } = mapping.dialect.tableConfig(mapping.table);
		const table = getTableName(mapping.table);
		const sequences: Record<string, number> = {};
		for (const key of Object.keys(context.sequences ?? {})) {
			const column = columnOf(mapping, key);
			const { id, where } = sequenceCounterOf(context, key, data);
			const counter = `${schema === undefined ? "" : `${schema}.`}${table}:${id}`;
			const given = sequenceNumberOf(data[key]);
			const { returning } = mapping.dialect;
			const last = { value: counters.value };
			if (given !== undefined) {
				// A row moved with its number: the next ones are higher.
				const raised = tx
					.update(counters)
					.set({ value: given })
					.where(and(eq(counters.counter, counter), lt(counters.value, given)));
				yield returning ? raised.returning(last) : raised;
				sequences[key] = given;
				continue;
			}
			/** The first number follows the highest one stored. */
			const first = (): SQL => {
				const { renamedFrom = {} } = context.sequences?.[key] ?? {};
				// The column a key had before it was renamed, while the table has it.
				const older = (name: string): Column | undefined =>
					mapping.columns[renamedFrom[name] ?? name];
				const rows = and(
					...Object.entries(where).map(([by, value]) => {
						if (value === null) return sql`1 = 0`;
						const held = columnOf(mapping, by);
						const before = older(by);
						const same = exactly(mapping, held, value);
						return before === undefined || before === held
							? same
							: or(same, and(isNull(held), exactly(mapping, before, value)));
					}),
				);
				const before = older(key);
				const numbers =
					before === undefined || before === column
						? column
						: sql`COALESCE(${column}, ${before})`;
				return sql`(SELECT COALESCE(MAX(${numbers}), 0) + 1 FROM ${mapping.table}${rows === undefined ? sql`` : sql` WHERE ${rows}`})`;
			};
			if (!returning) {
				sequences[key] = yield* nextNumber(tx, counters, counter, first());
				continue;
			}
			const next = { value: sql`${counters.value} + 1` };
			let [made] = yield tx
				.update(counters)
				.set(next)
				.where(eq(counters.counter, counter))
				.returning(last);
			if (!made) {
				[made] = yield tx
					.insert(counters)
					.values({ counter, value: first() })
					.onConflictDoUpdate({ target: counters.counter, set: next })
					.returning(last);
			}
			sequences[key] = Number(made?.value);
		}
		const numbered = { ...data, ...sequences };
		const row = dataOf(mapping, numbered);
		if (mapping.dialect.checksWrites) assertFits(context, mapping, row);
		yield* uniqueChecks(tx, context, mapping, numbered, false);
		if (data.id === undefined) delete row[mapping.property.id as string];
		let assigned: unknown;
		if (mapping.dialect.returning) {
			const [stored] = yield tx
				.insert(mapping.table)
				.values(row)
				.returning({ id: columnOf(mapping, "id") });
			assigned = stored?.id;
		} else {
			const [header] = (yield tx.insert(mapping.table).values(row)) as [
				{ readonly insertId: unknown },
			];
			assigned = header.insertId;
		}
		return {
			id: (data.id ?? assignedIdOf(assigned)) as string | number,
			sequences,
		};
	}

	/** The statements of `work` in a transaction of their own, or a savepoint of the current one. */
	const whole = async <Result>(
		exec: Executor,
		work: (tx: Executor) => Statements<Result>,
	): Promise<Result> => {
		// On MySQL a transaction is READ COMMITTED, and a savepoint is our own:
		// that of Drizzle tells its own error once a deadlock undid everything.
		if (dialectOfDb(exec).ownsTransactions) {
			return isMysqlTransaction(exec)
				? await inSavepoint(exec, () => inTurn(work(exec)))
				: await inOneTransaction(exec, (tx) => inTurn(work(tx)));
		}
		if (!isSyncSqlite(exec)) {
			return await exec.transaction((tx: Executor) => inTurn(work(tx)));
		}
		// Without an await while it holds the lock of the database: another
		// connection of this process would wait for it and never let it end.
		const name = `afora_sq_${++savepoints}`;
		exec.run(sql.raw(`SAVEPOINT ${name}`));
		try {
			const made = atOnce(work(exec));
			exec.run(sql.raw(`RELEASE ${name}`));
			return made;
		} catch (error) {
			exec.run(sql.raw(`ROLLBACK TO ${name}`));
			exec.run(sql.raw(`RELEASE ${name}`));
			throw error;
		}
	};

	/** `insertNumbered`, whole or not at all. */
	const numbered = async (
		exec: Executor,
		context: RepositoryContext,
		mapping: Mapping,
		data: RepositoryData,
	) => {
		try {
			return await whole(exec, (tx) =>
				insertNumbered(tx, context, mapping, data),
			);
		} catch (error) {
			if (lacksSequences(error)) {
				invalid(
					`"${context.name}" has a sequence, and the database has no table "${SEQUENCES_TABLE}" for its counters: create it from drizzleSequencesTable, see the README.`,
				);
			}
			throw error;
		}
	};

	const write = async (
		context: RepositoryContext,
		mapping: Mapping,
		work: () => Promise<unknown>,
	) => {
		try {
			return await work();
		} catch (error) {
			const key = violatedKey(
				error,
				mapping,
				context.scope?.key,
				settings.dialect,
			);
			if (key === undefined) throw error;
			const violation = new RepositoryUniqueViolation({
				source: context.name,
				details: { key },
			});
			refusedByDatabase.add(violation);
			throw violation;
		}
	};

	/**
	 * Runs one operation; a driver error leaves it as an `UnexpectedError`
	 * without the SQL or the bound parameters (see `driverFailure`).
	 */
	/**
	 * The rows of `query`. When Postgres refuses a value, and takes the same
	 * query without its `after`, the value is one of the cursor. In a
	 * transaction, which the error aborted, there is no telling.
	 */
	const page = async (
		context: RepositoryContext,
		query: KeysetQuery,
	): Promise<RepositoryData[]> => {
		try {
			return await select(context, query, false);
		} catch (error) {
			if (query.after === undefined || !isValueRefused(error)) throw error;
			const { after: _after, ...rest } = query;
			const taken = await select(context, { ...rest, limit: 1 }, false).then(
				() => true,
				() => false,
			);
			if (taken) badCursor(context.name, error);
			throw error;
		}
	};

	const guarded = <Result>(
		context: RepositoryContext,
		operation: string,
		work: (exec: Executor) => Promise<Result>,
		alone = false,
	): Promise<Result> => {
		const run =
			checks === undefined
				? work
				: async (at: Executor) => {
						await checks(at, context);
						return work(at);
					};
		const attempt = () =>
			alone && hooks.alone !== undefined ? hooks.alone(run) : hooks.guard(run);
		return shielded(context.name, operation, () =>
			// Outside a transaction of the caller, an operation is one of its own.
			dialectOfDb(exec).operationsRunAlone && !hooks.inTransaction()
				? againOnDeadlock(attempt)
				: attempt(),
		);
	};

	const notFound = (context: RepositoryContext, id: string | number) =>
		new RepositoryEntityNotFound({ source: context.name, details: { id } });

	/**
	 * The tenant of a write: the column of the scope, the value of the call, and
	 * the condition that goes into the statement itself, so that a concurrent
	 * change cannot pass between a read and the write. `undefined` without a
	 * scope or without a value (`app.migrate`).
	 */
	const tenantOf = (context: RepositoryContext, mapping: Mapping) => {
		const scope = context.scope;
		if (scope?.value === undefined) return undefined;
		const column = columnOf(mapping, scope.key);
		const { value } = scope;
		return {
			key: scope.key,
			selected: selected(mapping, scope.key),
			guard: fits(column, value) ? eq(column, value) : sql`1 = 0`,
			refuses: (stored: unknown) => stored !== value,
			mismatch: (id: string | number) =>
				new TenantMismatch({
					source: context.name,
					details: { key: scope.key, id },
				}),
		};
	};

	/** The row of `id` as `writeLocked` holds it on MySQL. */
	const lockedRow = (
		context: RepositoryContext,
		mapping: Mapping,
		id: string | number,
		expected: number | undefined,
	): LockedRow => {
		const column = columnOf(mapping, "id");
		const tenant = tenantOf(context, mapping);
		return {
			table: mapping.table,
			id: column,
			row: isRow(column, id),
			tenant: tenant && {
				selected: tenant.selected,
				refuses: tenant.refuses,
				mismatch: () => tenant.mismatch(id),
			},
			version:
				expected === undefined
					? undefined
					: { column: versionOf(context, mapping), expected },
			notFound: () => notFound(context, id),
			conflict: (stored) => versionConflict(context, id, expected, stored),
		};
	};

	const versionConflict = (
		context: RepositoryContext,
		id: string | number,
		expected: number | undefined,
		stored: unknown,
	) =>
		new RepositoryConcurrencyConflict({
			source: context.name,
			details: {
				id,
				expected: expected as number,
				...(typeof stored === "number" ? { actual: stored } : {}),
			},
		});

	/** The `version` column, which an expected version needs. */
	const versionOf = (context: RepositoryContext, mapping: Mapping): Column =>
		mapping.columns.version ??
		invalid(
			`The table of "${context.name}" has no "version" column, which a versioned entity needs.`,
		);

	/** What `increment` sets: each delta added to its column, and `set` as it is. */
	const incrementOf = (
		context: RepositoryContext,
		mapping: Mapping,
		deltas: Readonly<Record<string, number>>,
		set: RepositoryData = {},
	): Record<string, unknown> => {
		const changes: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(set)) {
			if (value === undefined) continue;
			const column = mapping.columns[key];
			if (!column) invalid(`"${key}" has no column in the table.`);
			changes[mapping.property[key] as string] = toColumn(column, value);
			withKept(changes, mapping.kept, set, [key]);
		}
		for (const [key, delta] of Object.entries(deltas)) {
			const column = mapping.columns[key];
			if (!column)
				invalid(`"${key}" has no column in the table of "${context.name}".`);
			// It is bound inside the sum, where no later check sees it.
			const rounded =
				mapping.dialect.checksWrites && altered(column, delta) !== undefined;
			if (rounded || (mapping.dialect.bindable && !Number.isFinite(delta)))
				refuseValue(context, key, `What is added to "${key}" is not a number.`);
			changes[mapping.property[key] as string] =
				sql`coalesce(${column}, 0) + ${delta}`;
		}
		return changes;
	};

	return {
		capabilities: capabilitiesOf(exec),
		findOne: (context, query = {}) =>
			guarded(
				context,
				"findOne",
				async () => (await select(context, query, true))[0],
			),
		findMany: (context, query = {}) =>
			guarded(context, "findMany", () => page(context, query)),
		count: (context, query = {}) =>
			guarded(context, "count", async () => {
				const mapping = mappingOf(settings, context);
				const { search: asked } = query;
				if (asked && !mapping.dialect.hasSearch)
					badQuery("search is not supported on MySQL.");
				const search = asked && searchStatementOf(context.name, mapping, asked);
				const searched = new Set<string>(search?.properties);
				const matching = and(
					whereOf(mapping, context, { ...query, limit: undefined }, searched),
					search?.matching,
				);
				if (search !== undefined) await assertSearch(context, mapping);
				await assertFilled(
					settings.filled,
					exec,
					context,
					mapping,
					searched,
					hooks.inTransaction(),
				);
				const [found] = await exec
					.select({ total: sql<number>`count(*)` })
					.from(mapping.table)
					.where(matching);
				return Number(found?.total ?? 0);
			}),
		aggregate: (context, query, aggregation) =>
			guarded(context, "aggregate", async () => {
				const mapping = mappingOf(settings, context);
				const searched = new Set<string>();
				const matching = whereOf(mapping, context, query, searched);
				await assertFilled(
					settings.filled,
					exec,
					context,
					mapping,
					searched,
					hooks.inTransaction(),
				);
				for (const group of aggregation.by) {
					// A period and a currency are short whatever holds them.
					if (group.every === undefined && group.part === undefined)
						assertSortsWhole(mapping, context, group.key);
				}
				const { table, dialect } = mapping;
				const { fields, from, groupBy, rowOf } = aggregateStatementOf(
					{
						table,
						dialect,
						columnOf: (key) => columnOf(mapping, key),
						isText: (key) => orderKindOf(context.entity, key) === "text",
						refuse: badQuery,
					},
					aggregation,
					matching,
					exactSumOf,
				);
				const selected = exec.select(fields).from(from);
				const rows = (await (groupBy.length === 0
					? selected
					: selected.groupBy(...groupBy).limit(aggregation.limit))) as Record<
					string,
					unknown
				>[];
				return rows.map(rowOf);
			}),
		insert: (context, data) =>
			context.sequences !== undefined
				? guarded(
						context,
						"insert",
						async (at) => {
							const mapping = mappingOf(settings, context);
							return (await write(context, mapping, () =>
								numbered(at, context, mapping, data),
							)) as Awaited<ReturnType<typeof numbered>>;
						},
						true,
					)
				: guarded(context, "insert", async () => {
						const mapping = mappingOf(settings, context);
						const row = dataOf(mapping, data);
						if (mapping.dialect.checksWrites) assertFits(context, mapping, row);
						await assertUnique(context, mapping, data, false);
						if (data.id === undefined) {
							// The database assigns the id (an auto-increment, serial or
							// identity column): the row goes without one.
							delete row[mapping.property.id as string];
							if (!mapping.dialect.returning) {
								const [header] = (await write(context, mapping, () =>
									exec.insert(mapping.table).values(row),
								)) as [{ readonly insertId: unknown }];
								return {
									id: assignedIdOf(header.insertId) as string | number,
								};
							}
							const [made] = (await write(context, mapping, () =>
								exec
									.insert(mapping.table)
									.values(row)
									.returning({ id: columnOf(mapping, "id") }),
							)) as { readonly id: unknown }[];
							return { id: assignedIdOf(made?.id) as string | number };
						}
						await write(context, mapping, () =>
							exec.insert(mapping.table).values(row),
						);
						return undefined;
					}),
		update: (context, data, options = {}) =>
			guarded(context, "update", async () => {
				const mapping = mappingOf(settings, context);
				const row = dataOf(mapping, data);
				// The id never changes, and an identity column refuses to be set.
				delete row[mapping.property.id as string];
				const id = columnOf(mapping, "id");
				const { expectedVersion: expected } = options;
				if (!mapping.dialect.returning) {
					assertFits(context, mapping, row);
					const held = lockedRow(context, mapping, data.id as string, expected);
					return writeLocked(exec, held, async (tx) => {
						await inTurn(uniqueChecks(tx, context, mapping, data, true));
						await write(context, mapping, () =>
							tx.update(mapping.table).set(row).where(held.row),
						);
					});
				}
				const version =
					expected === undefined ? undefined : versionOf(context, mapping);
				const tenant = tenantOf(context, mapping);
				const [existing] = (await exec
					.select({ id, ...(tenant ? { tenant: tenant.selected } : {}) })
					.from(mapping.table)
					.where(isRow(id, data.id as string))
					.limit(1)) as { tenant?: unknown }[];
				if (!existing) throw notFound(context, data.id as string);
				if (tenant?.refuses(existing.tenant))
					throw tenant.mismatch(data.id as string);
				await assertUnique(context, mapping, data, true);
				const attempt = async () =>
					(
						(await write(context, mapping, () =>
							exec
								.update(mapping.table)
								.set(row)
								.where(
									and(
										isRow(id, data.id as string),
										tenant?.guard,
										// A row stored before the entity was versioned has no
										// version (null): it reads back as version 1.
										version === undefined
											? undefined
											: expected === 1
												? or(eq(version, 1), isNull(version))
												: eq(version, expected),
									),
								)
								.returning({ id }),
						)) as unknown[]
					).length > 0;
				if (await attempt()) return;
				if (version === undefined && !tenant) return;
				// The version and the tenant checked in the same statement: another
				// write came first.
				const [stored] = (await exec
					.select({
						...(version ? { version } : {}),
						...(tenant ? { tenant: tenant.selected } : {}),
					})
					.from(mapping.table)
					.where(isRow(id, data.id as string))
					.limit(1)) as { version?: unknown; tenant?: unknown }[];
				if (!stored) throw notFound(context, data.id as string);
				if (tenant?.refuses(stored.tenant))
					throw tenant.mismatch(data.id as string);
				if (version === undefined) {
					// The row held the tenant again: once more, then refuse.
					if (await attempt()) return;
					throw (tenant as NonNullable<typeof tenant>).mismatch(
						data.id as string,
					);
				}
				throw versionConflict(
					context,
					data.id as string,
					expected,
					stored.version,
				);
			}),
		increment: (context, id, deltas, options = {}) =>
			guarded(context, "increment", async () => {
				const mapping = mappingOf(settings, context);
				const idColumn = columnOf(mapping, "id");
				const changes = incrementOf(context, mapping, deltas, options.set);
				const tenant = tenantOf(context, mapping);
				/** A row held by another tenant, found once the write found nothing. */
				const refusedRow = async () => {
					if (!tenant) return;
					const [stored] = (await exec
						.select({ tenant: tenant.selected })
						.from(mapping.table)
						.where(isRow(idColumn, id))
						.limit(1)) as { tenant?: unknown }[];
					if (stored && tenant.refuses(stored.tenant))
						throw tenant.mismatch(id);
				};
				const deleted = mapping.columns.deletedAt;
				const alive = deleted ? isNull(deleted) : undefined;
				// For an entity that expires, an expired row counts as absent.
				const expiry = expiryKeyOf(context);
				const expiryColumn =
					expiry === undefined ? undefined : columnOf(mapping, expiry);
				const fresh =
					expiryColumn === undefined
						? undefined
						: or(
								isNull(expiryColumn),
								gt(
									expiryColumn,
									instantOf(
										mapping,
										expiryColumn,
										options.now ?? new Date().toISOString(),
									),
								),
							);
				if (!mapping.dialect.returning) {
					const idProperty = mapping.property.id as string;
					const create =
						options.create === undefined
							? undefined
							: dataOf(mapping, { ...options.create, id });
					assertFits(context, mapping, changes);
					if (create) assertFits(context, mapping, create);
					const takenId = () =>
						new RepositoryUniqueViolation({
							source: context.name,
							details: { key: "id" },
						});
					const stored = await incrementLocked(exec, {
						table: mapping.table,
						id: idColumn,
						idProperty,
						row: isRow(idColumn, id),
						selection: mapping.selection,
						tenant: tenant && {
							selected: tenant.selected,
							refuses: tenant.refuses,
							mismatch: () => tenant.mismatch(id),
						},
						deleted,
						fresh,
						changes,
						create,
						notFound: () => notFound(context, id),
						takenId,
						isTakenId: (error) =>
							error instanceof RepositoryUniqueViolation &&
							(error.details as { readonly key: string }).key === "id",
						write: (statement) =>
							write(context, mapping, async () => statement()),
					});
					return dataFromRow(stored);
				}
				// The row is read first: a tenant column may compare more loosely in SQL than here.
				await refusedRow();
				const increased = async () => {
					const [updated] = (await write(context, mapping, () =>
						exec
							.update(mapping.table)
							.set(changes)
							.where(and(isRow(idColumn, id), alive, fresh, tenant?.guard))
							.returning(mapping.selection),
					)) as Record<string, unknown>[];
					return updated && dataFromRow(updated);
				};
				if (options.create === undefined) {
					const updated = await increased();
					if (updated) return updated;
					await refusedRow();
					throw notFound(context, id);
				}
				const row = dataOf(mapping, { ...options.create, id });
				if (
					mapping.dialect.conflictOnIdOnly &&
					context.unique.some((key) => key !== "id")
				) {
					// `ON CONFLICT (id)` does not cover the other unique indexes, where
					// a call that creates the same row at once may be met first. A row
					// that is there takes one statement; for one that is not, the
					// insert waits for that call, and leaves its row to the upsert.
					const updated = await increased();
					if (updated) return updated;
					const [inserted] = (await write(context, mapping, () =>
						exec
							.insert(mapping.table)
							.values(row)
							.onConflictDoNothing()
							.returning(mapping.selection),
					)) as Record<string, unknown>[];
					if (inserted) return dataFromRow(inserted);
				}
				// One statement: inserted, or incremented when a row holds the id.
				const [stored] = (await write(context, mapping, () =>
					exec
						.insert(mapping.table)
						.values(row)
						.onConflictDoUpdate({
							target: idColumn,
							set:
								fresh === undefined
									? changes
									: replacingExpired(mapping, changes, fresh, settings.dialect),
							...(and(alive, tenant?.guard)
								? { setWhere: and(alive, tenant?.guard) as SQL }
								: {}),
						})
						.returning(mapping.selection),
				)) as Record<string, unknown>[];
				// A soft-deleted row keeps its id, as an insert finds.
				if (!stored) {
					await refusedRow();
					throw new RepositoryUniqueViolation({
						source: context.name,
						details: { key: "id" },
					});
				}
				return dataFromRow(stored);
			}),
		patch: (context, id, set, options = {}) =>
			guarded(context, "patch", async () => {
				const mapping = mappingOf(settings, context);
				const { name, scope } = context;
				const table = {
					...mapping,
					name,
					toColumn,
					invalid,
					languageOf: (key: string) => languageOf(mapping, context, key)?.value,
				};
				const idColumn = columnOf(mapping, "id");
				const changes = patchChangesOf(table, set, options);
				// One condition, in the statement that writes: nothing is read first.
				const matches = and(
					isRow(idColumn, id),
					whereOf(mapping, context, { where: options.where, now: options.now }),
					...absentConditionsOf(table, options),
					scope?.value === undefined
						? undefined
						: exactly(mapping, columnOf(mapping, scope.key), scope.value),
				);
				const unique = context.unique.some((key) => !isMissing(set[key]));
				const own = scope === undefined ? {} : { [scope.key]: scope.value };
				if (!mapping.dialect.returning) {
					assertFits(context, mapping, changes);
					const row = isRow(idColumn, id);
					const stored = await patchLocked(
						exec,
						{
							table: mapping.table,
							id: idColumn,
							row,
							matches,
							selection: mapping.selection,
						},
						async (tx) => {
							if (unique)
								await inTurn(
									uniqueChecks(
										tx,
										context,
										mapping,
										{ ...own, ...set, id },
										true,
									),
								);
							await write(context, mapping, () =>
								tx.update(mapping.table).set(changes).where(row),
							);
						},
					);
					return stored === undefined ? undefined : dataFromRow(stored);
				}
				if (unique) {
					// A unique key, for a table with no unique index of it.
					const [found] = await exec
						.select({ id: idColumn })
						.from(mapping.table)
						.where(matches)
						.limit(1);
					if (!found) return undefined;
					await assertUnique(context, mapping, { ...own, ...set, id }, true);
				}
				const [stored] = (await write(context, mapping, () =>
					exec
						.update(mapping.table)
						.set(changes)
						.where(matches)
						.returning(mapping.selection),
				)) as Record<string, unknown>[];
				return stored === undefined ? undefined : dataFromRow(stored);
			}),
		writeMany: (context, query, given) =>
			guarded(
				context,
				"writeMany",
				async (at) => {
					const mapping = mappingOf(settings, context);
					const { scope } = context;
					const searched = new Set<string>();
					const matches = and(
						whereOf(mapping, context, query, searched),
						scope?.value === undefined
							? undefined
							: exactly(mapping, columnOf(mapping, scope.key), scope.value),
					);
					await assertFilled(
						settings.filled,
						at,
						context,
						mapping,
						searched,
						hooks.inTransaction(),
					);
					const { deltas = {}, limit, remove = false, set = {} } = given;
					const table = { ...mapping, name: context.name, toColumn, invalid };
					const changes = remove
						? undefined
						: {
								...incrementOf(context, mapping, deltas),
								...patchChangesOf(table, set, given),
							};
					if (changes && mapping.dialect.checksWrites)
						assertFits(context, mapping, changes);
					const idColumn = columnOf(mapping, "id");
					const target = {
						table: mapping.table,
						id: idColumn,
						matches,
						changes,
						added: Object.fromEntries(
							Object.keys(deltas).map((key) => [key, columnOf(mapping, key)]),
						),
						bounds: given.bounds,
					};
					try {
						const count = await write(context, mapping, () =>
							whole(at, (tx) =>
								manyWrittenBy(tx, target, limit, mapping.dialect),
							),
						);
						return { count: count as number };
					} catch (error) {
						if (error === PAST_LIMIT) return undefined;
						if (error instanceof OutsideBounds) {
							return { count: 0, outside: error.keys };
						}
						// The column may hold less than the key.
						if (Object.keys(deltas).length > 0 && isOutOfRange(error)) {
							return { count: 0, outside: Object.keys(deltas) };
						}
						throw error;
					}
				},
				true,
			),
		remove: (context, id, options = {}) =>
			guarded(context, "remove", async () => {
				const mapping = mappingOf(settings, context);
				const column = columnOf(mapping, "id");
				const tenant = tenantOf(context, mapping);
				const { expectedVersion: expected } = options;
				if (!mapping.dialect.returning) {
					const held = lockedRow(context, mapping, id, expected);
					return writeLocked(exec, held, (tx) =>
						write(context, mapping, () =>
							tx.delete(mapping.table).where(held.row),
						),
					);
				}
				const version =
					expected === undefined ? undefined : versionOf(context, mapping);
				if (tenant) {
					const [before] = (await exec
						.select({ tenant: tenant.selected })
						.from(mapping.table)
						.where(isRow(column, id))
						.limit(1)) as { tenant?: unknown }[];
					if (before && tenant.refuses(before.tenant))
						throw tenant.mismatch(id);
				}
				const removed = await exec
					.delete(mapping.table)
					.where(
						and(
							isRow(column, id),
							tenant?.guard,
							// A row stored before the entity was versioned has no
							// version (null): it reads back as version 1.
							version === undefined
								? undefined
								: expected === 1
									? or(eq(version, 1), isNull(version))
									: eq(version, expected),
						),
					)
					.returning({ id: column });
				if (removed.length > 0) return;
				if (tenant || version) {
					const [stored] = (await exec
						.select({
							...(version ? { version } : {}),
							...(tenant ? { tenant: tenant.selected } : {}),
						})
						.from(mapping.table)
						.where(isRow(column, id))
						.limit(1)) as { version?: unknown; tenant?: unknown }[];
					if (stored && tenant?.refuses(stored.tenant))
						throw tenant.mismatch(id);
					if (stored && version) {
						throw versionConflict(context, id, expected, stored.version);
					}
				}
				throw notFound(context, id);
			}),
		transaction: hooks.transaction,
		copiesInClear: (context, { keys }) => {
			const mapping = mappingOf(settings, context);
			const id = columnOf(mapping, "id");
			return copiesInClearOf(
				mapping,
				settings,
				(work) => guarded(context, "copiesInClear", work),
				(ids) =>
					inArray(
						id,
						ids.map((each) => toColumn(id, each)),
					),
				keys,
			);
		},
		fillText: async (context, options) => {
			const mapping = mappingOf(settings, context);
			if (mapping.kept.length === 0) return undefined;
			return fillFolded(
				{
					context,
					mapping,
					dialect: settings.dialect,
					// Each step in a turn of its own, so that other calls go on.
					run: (work) => guarded(context, "fillText", work),
					equals: (column, value) =>
						isMissing(value)
							? isNull(column)
							: exactly(mapping, column, toColumn(column, value)),
					after: (id) => compare(mapping, columnOf(mapping, "id"), ">", id),
					byId: mapping.dialect.collated(columnOf(mapping, "id")),
				},
				options,
			);
		},
	};
}

/**
 * What the upsert of `increment` sets on a row that holds the id: `changes`
 * while it is `fresh`, and every column of the row it was to insert once it
 * expired, which so replaces it.
 */
function replacingExpired(
	mapping: Mapping,
	changes: Readonly<Record<string, unknown>>,
	fresh: SQL,
	dialect: DdlDialect,
): Record<string, unknown> {
	const set: Record<string, unknown> = {};
	const replace = (key: string, column: Column) => {
		const kept = Object.hasOwn(changes, key) ? changes[key] : column;
		set[key] =
			sql`CASE WHEN ${fresh} THEN ${kept} ELSE excluded.${sql.identifier(columnNameOf(column, dialect))} END`;
	};
	for (const [dataKey, column] of Object.entries(mapping.columns)) {
		const key = mapping.property[dataKey] as string;
		if (key === "id") continue;
		replace(key, column);
	}
	for (const { property, column } of mapping.kept) replace(property, column);
	return set;
}

/** One executor, and how a transaction begins over it. */
export interface Connection {
	readonly exec: Executor;
	/** Runs `work` in a transaction, or in a savepoint of the current one. */
	transaction<Result>(
		work: (inner: Connection) => Promise<Result>,
	): Promise<Result>;
	/** Whether the database ended the transaction it is in. */
	over(): boolean;
	/** What it ended the transaction with, which everything after fails with. */
	lost?(): { readonly error: unknown } | undefined;
	/** Told of each error an operation of the transaction fails with. */
	failed?(error: unknown): void;
	/** The same connection through `db`, another Drizzle database over its client. */
	through?(db: Executor): Connection;
}

/** The connection of an asynchronous driver, which runs its own transactions. */
const connectionOf = (exec: Executor): Connection => ({
	exec,
	transaction: (work) =>
		exec.transaction((tx: Executor) => work(connectionOf(tx))),
	over: () => false,
});

let savepoints = 0;

/**
 * The connection of a synchronous SQLite driver (`bun:sqlite`,
 * `better-sqlite3`). These run the callback of `db.transaction` to its first
 * `await`, so the transactions of such a database are driven by hand with
 * `BEGIN` and `SAVEPOINT`. One that is `writing` takes the write lock of the
 * file as it begins, which waits (`busy_timeout`) for another process; one that
 * reads first is refused at once when the other wrote meanwhile.
 */
function manualConnection(
	db: Executor,
	/** Of the transaction it is in: why a savepoint of it could not be undone. */
	broken?: { by?: { readonly error: unknown } },
	writing = false,
): Connection {
	/** Runs a statement of the transaction; a driver error leaves without the SQL. */
	const statement = (query: SQL) =>
		shielded(SOURCE, "transaction", () => db.run(query));
	return {
		exec: db,
		over: () => broken?.by !== undefined,
		through: (other) => manualConnection(other, broken),
		async transaction(work) {
			const root = broken === undefined;
			const name = `afora_sp_${++savepoints}`;
			const begin = writing ? sql`BEGIN IMMEDIATE` : sql`BEGIN`;
			await statement(root ? begin : sql.raw(`SAVEPOINT ${name}`));
			// SQLite ends the whole transaction on some errors: every scope of it
			// has ended then, as what one wrote would be outside of it.
			const whole: NonNullable<typeof broken> = broken ?? {};
			try {
				const result = await work(manualConnection(db, whole));
				if (whole.by !== undefined) throw whole.by.error;
				await statement(root ? sql`COMMIT` : sql.raw(`RELEASE ${name}`));
				return result;
			} catch (error) {
				if (whole.by !== undefined) {
					// It may still be open, and there is nothing more to say if not.
					if (root) await statement(sql`ROLLBACK`).catch(() => {});
				} else if (root) await statement(sql`ROLLBACK`);
				else {
					try {
						await statement(sql.raw(`ROLLBACK TO ${name}`));
						await statement(sql.raw(`RELEASE ${name}`));
					} catch {
						whole.by = { error };
					}
				}
				throw error;
			}
		},
	};
}

/** The unique violations a statement failed with, not those a read found before it. */
const refusedByDatabase = new WeakSet<Exception>();

/** An open transaction, or savepoint. */
interface Scope extends Place {
	readonly outer: Scope | undefined;
	/** Those of the provider it was opened with. */
	readonly settings: Settings;
	/** Of the connection its outermost transaction runs on, when it is a single one. */
	readonly root: Turns | undefined;
	readonly connection: Connection;
	/** Of its operations and of those nested in it. */
	readonly turns: Turns;
	/** The transactions open in it. */
	readonly nested: OpenNested;
	/** What its operations failed with, which its work may have caught. */
	readonly failures: unknown[];
	/** Of the whole transaction. */
	readonly activity: Activity;
}

/**
 * Throws when one of the `failures` left the transaction of `exec` aborted.
 * Postgres answers its COMMIT with a rollback, which is not an error, and a
 * driver may not tell (`pg`).
 */
async function assertCommits(
	exec: Executor,
	failures: readonly unknown[],
): Promise<void> {
	const dialect = dialectOfDb(exec);
	if (failures.length === 0 || !dialect.abortsTransaction) return;
	try {
		await dialect.run(exec, sql`SELECT 1`);
	} catch (aborted) {
		// The first error of the database is the one that aborted it.
		const first = failures.find(
			(error) => !(error instanceof Exception) || refusedByDatabase.has(error),
		);
		throw first ?? aborted;
	}
}

/** Throws once the database ended the transaction, with what it did so with. */
const assertKept = ({ connection }: Scope): void => {
	const lost = connection.lost?.();
	if (lost) throw driverFailure(lost.error, SOURCE, "transaction");
	if (connection.over()) throw hasEnded();
};

const assertOpen = (scope: Scope): void => {
	if (!scope.alive()) throw hasEnded();
	assertKept(scope);
};

/**
 * Transactions over a connection; with `outer`, those nested in a scope. One
 * takes the turn of `turns` for itself from its first statement to its last.
 */
function transactionsOver(
	settings: Settings,
	connection: Connection,
	turns: Turns | undefined,
	outer?: Scope,
): Transaction {
	const transact = async <Result>(
		run: (provider: IRepositoryProvider) => Promise<Result>,
		stopped: Promise<never>,
	): Promise<Result> => {
		// What `run` threw passes as it is; a failure of the driver (to begin,
		// commit or roll back) leaves without the SQL or its parameters.
		let failure: { readonly error: unknown } | undefined;
		const around = placeNow();
		const begin = () => {
			// The one around may have ended while this one waited for its turn.
			if (outer) assertOpen(outer);
			return connection.transaction(async (inner) => {
				let running = true;
				const scope: Scope = {
					outer,
					settings,
					root: outer ? outer.root : turns,
					around,
					connection: inner,
					turns: turnsOf(),
					nested: openNested(),
					failures: [],
					activity: outer?.activity ?? { count: 0, open: true },
					alive: () => running && (outer?.alive() ?? true),
				};
				let result: Result;
				try {
					// Or while it began.
					if (outer) assertOpen(outer);
					result = await Promise.race([
						runIn(scope, () => run(scoped(settings, scope))),
						stopped,
					]);
				} catch (error) {
					failure = { error };
					throw error;
				} finally {
					running = false;
					if (!outer) scope.activity.open = false;
					// One nested that nobody waited for rolls back before this one ends,
					// and the operations asked for by then end in it.
					await scope.nested.end(hasEnded());
					await scope.turns.alone(() => {});
				}
				await assertCommits(inner.exec, scope.failures);
				return result;
			});
		};
		try {
			return await (turns ? turns.alone(begin) : begin());
		} catch (error) {
			if (failure && failure.error === error) throw error;
			throw driverFailure(error, SOURCE, "transaction");
		}
	};
	return (run) => runNested(outer?.nested, (stopped) => transact(run, stopped));
}

/** Runs `work` in the turn of `at`, an open transaction. */
async function runAt<Result>(
	at: Scope,
	kind: keyof Turns,
	work: (exec: Executor) => Promise<Result>,
): Promise<Result> {
	assertOpen(at);
	at.activity.count++;
	return at.turns[kind](async () => {
		assertKept(at);
		try {
			return await work(at.connection.exec);
		} catch (error) {
			// Before the next one takes its turn.
			at.connection.failed?.(error);
			// One that runs alone has a savepoint of its own, undone by now.
			if (kind === "share") at.failures.push(error);
			throw error;
		}
	});
}

function scoped(settings: Settings, scope: Scope): IRepositoryProvider {
	const inTurnOf =
		(kind: keyof Turns): Guard =>
		async (work) =>
			runAt(innermost(scope), kind, work);
	// On MySQL a write is several statements, and after a deadlock the next one
	// would be committed by itself: each operation has the connection to itself.
	const shared = dialectOfDb(scope.connection.exec).operationsRunAlone
		? "alone"
		: "share";
	return providerOver(settings, scope.connection.exec, {
		guard: inTurnOf(shared),
		alone: inTurnOf("alone"),
		inTransaction: () => true,
		transaction: async (run) => {
			const at = innermost(scope);
			assertOpen(at);
			return transactionsOver(settings, at.connection, at.turns, at)(run);
		},
	});
}

/**
 * The provider of a synchronous SQLite database, which has a single
 * connection: a transaction waits for the operations that run outside of it,
 * and those asked for meanwhile, other transactions included, wait for it.
 *
 * The turns are of the client, so every provider over it takes them, whatever
 * Drizzle database it was given. The work of a transaction may ask another of
 * these providers and wait for the answer, which could never come in turn: it
 * runs in that transaction, whose connection it is. What it asks of the
 * provider the transaction was opened with, and not of the one it was given,
 * is meant for outside of it, and waits for its end (`ownWait`).
 */
function singleConnection(
	settings: Settings,
	db: Executor,
): { readonly provider: Over; readonly turn: Turn } {
	const connection = manualConnection(db);
	// Where the runtime cannot tell who asks, that wait would have no end.
	const turns = tellsPlaces()
		? turnsOfClient((db as { readonly $client?: object }).$client ?? db)
		: turnsOf();
	/** The transaction over the client that the caller runs in. */
	const around = () =>
		openPlace((place): place is Scope => (place as Scope).root === turns);
	/** That of another provider. */
	const joined = (): Scope | undefined => {
		const at = around();
		return at?.settings === settings ? undefined : at;
	};
	const writing = manualConnection(db, undefined, true);
	const provider = providerOver(settings, db, {
		guard: async (work) => {
			const at = around();
			if (at === undefined) return turns.share(() => work(db));
			if (at.settings !== settings) return runAt(at, "share", () => work(db));
			return ownWait(at.activity, (begin) =>
				turns.share(async () => {
					begin();
					return work(db);
				}),
			);
		},
		inTransaction: () => isTransaction(db) || joined() !== undefined,
		transaction: async <Result>(
			run: (provider: IRepositoryProvider) => Promise<Result>,
			options?: { readonly [HELD_ROW]?: boolean },
		) => {
			const at = around();
			const own = options?.[HELD_ROW] === true ? writing : connection;
			if (at === undefined) return transactionsOver(settings, own, turns)(run);
			if (at.settings === settings) {
				return ownWait(at.activity, (begin) =>
					transactionsOver(
						settings,
						{
							...own,
							transaction: async (work) => {
								begin();
								return own.transaction(work);
							},
						},
						turns,
					)(run),
				);
			}
			assertOpen(at);
			const inner = at.connection.through?.(db) ?? at.connection;
			return transactionsOver(settings, inner, at.turns, at)(run);
		},
	});
	return {
		provider,
		turn: (kind, work) => {
			// Its caller may be in a transaction, which would wait for it for ever.
			if (!tellsPlaces()) return work();
			const at = around();
			return at === undefined ? turns[kind](work) : runAt(at, kind, work);
		},
	};
}

/** Whether the application gave a transaction of its own as the `db`. */
const isTransaction = (db: Executor): boolean =>
	typeof db.rollback === "function";

function isSyncSqlite(db: Executor): boolean {
	return db.resultKind === "sync";
}

/**
 * A repository provider over a Drizzle database (SQLite, Postgres, MySQL or
 * MariaDB) and the
 * table of each repository. See the package README for the mapping rules.
 *
 * The provider is not made with `providerOf`: its `db` and `tables` are not
 * JSON, so it is an opaque provider, and extracting an application that uses
 * it needs an import mapping (`provider` / `repositories.<Name>.provider`) that
 * generates `drizzleProvider({ db, tables })`.
 */
export function drizzleProvider(
	options: DrizzleProviderOptions,
): DrizzleProvider {
	if (
		!options ||
		typeof options !== "object" ||
		!options.db ||
		typeof options.tables !== "object" ||
		options.tables === null
	)
		invalid("Expected { db, tables } with a Drizzle database and its tables.");
	const { db, tables, migrations } = options;
	if (
		migrations !== undefined &&
		migrations !== "apply" &&
		(typeof migrations !== "object" ||
			migrations === null ||
			typeof migrations.file !== "string" ||
			migrations.file.length === 0)
	)
		invalid('Expected migrations to be "apply" or { file } with a path.');
	const { createTables = false } = options;
	if (typeof createTables !== "boolean")
		invalid("Expected createTables to be a boolean.");
	if (createTables && migrations === undefined)
		invalid(
			'createTables needs migrations, "apply" or { file }: it says where the tables are created.',
		);
	const { transactions = "lazy" } = options;
	if (transactions !== "lazy" && transactions !== "eager")
		invalid('Expected transactions to be "lazy" or "eager".');
	assertMysqlDeclaration(db, tables);
	const settings: Settings = {
		tables,
		schemaVersionColumn: options.schemaVersionColumn ?? SCHEMA_VERSION_COLUMN,
		mappings: new WeakMap(),
		filled: new WeakMap(),
		text: declaredTextOf(options.text, tables),
		json: jsonReaderOf(db),
		dialect: (db as Executor).dialect,
		server: { mariadb: false },
	};
	const eager = transactionsOver(
		settings,
		dialectOfDb(db).ownsTransactions ? mysqlConnection(db) : connectionOf(db),
		undefined,
	);
	const single = isSyncSqlite(db) ? singleConnection(settings, db) : undefined;
	const provider =
		single?.provider ??
		providerOver(settings, db, {
			guard: (work) => work(db),
			inTransaction: () => isTransaction(db),
			transaction:
				transactions === "eager"
					? eager
					: lazyTransactions(async () => eager, capabilitiesOf(db)),
		});
	// What a readiness check asks: the smallest statement each dialect takes.
	const ping = async () => {
		const exec = db as Executor;
		const query = sql`SELECT 1`;
		await shielded(SOURCE, "ping", async () =>
			dialectOfDb(exec).run(exec, query),
		);
	};
	// What `app.migrate` asks in `check`, by a symbol the core knows.
	Object.assign(provider, {
		[Symbol.for("afora.missingColumns")]: (context: RepositoryContext) =>
			missingColumnsOf(settings, db, context),
	});
	if (migrations === undefined)
		return Object.assign(provider, { ping }) as DrizzleProvider;
	return Object.assign(provider, {
		ping,
		...evolutionOf(settings, db, migrations, createTables, single?.turn),
	}) as DrizzleProvider;
}
