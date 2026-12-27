import {
	Exception,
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
	RepositoryContext,
	RepositoryData,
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
	ne,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import {
	type PgDatabase,
	getTableConfig as pgConfigOf,
} from "drizzle-orm/pg-core";
import {
	type BaseSQLiteDatabase,
	getTableConfig as sqliteConfigOf,
} from "drizzle-orm/sqlite-core";
import { driverFailure, shielded } from "./driver-error";
import { type JsonReader, jsonReaderOf, readOf } from "./json-column";
import {
	columnNameOf,
	type Dialect,
	journalOf,
	migrateOf,
	quote,
	snakeCaseOf,
} from "./migrate";
import { distinctUniqueNameOf, storedNameOf, uniqueNameOf } from "./names";
import {
	hasEnded,
	type OpenNested,
	openNested,
	runNested,
} from "./open-nested";
import {
	innermost,
	openPlace,
	type Place,
	placeNow,
	runIn,
	tellsPlaces,
} from "./place";
import { scopeOfTable } from "./scope-registry";
import { type Turn, type Turns, turnsOf, turnsOfClient } from "./turns";

/** The Drizzle databases the provider supports: SQLite (any driver) and Postgres (any driver). */
// biome-ignore-start lint/suspicious/noExplicitAny: the generics of Drizzle databases are driver specific
export type DrizzleDatabase =
	| BaseSQLiteDatabase<any, any, any, any>
	| PgDatabase<any, any, any>;
// biome-ignore-end lint/suspicious/noExplicitAny: see above

/** A Drizzle table of either dialect. */
// biome-ignore lint/suspicious/noExplicitAny: tables are checked at runtime
export type DrizzleTable = any;

export interface DrizzleProviderOptions {
	/** The Drizzle database, or a transaction of it. */
	readonly db: DrizzleDatabase;
	/**
	 * The table of each repository: keyed by the name of the repository
	 * (`UserRepository`) or, failing that, by the name of the entity (`User`).
	 * Both come from the `name` option of `entityOf` when it has one, and from
	 * the name of the class otherwise, which a minifier changes.
	 */
	readonly tables: Readonly<Record<string, DrizzleTable>>;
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
	 * The column holding the schema version of each row (the `$v` key of
	 * `context.schema`), by its SQL name or its key in the Drizzle table.
	 * Defaults to `schema_version`; used when the table has it.
	 */
	readonly schemaVersionColumn?: string;
}

/** What the scopes of one provider share. */
export interface Settings {
	readonly tables: DrizzleProviderOptions["tables"];
	readonly schemaVersionColumn: string;
	readonly mappings: WeakMap<object, Mapping>;
	/** How the JSON columns of Postgres are read. */
	readonly json: JsonReader;
	/** The dialect of the database, which names the columns. */
	readonly dialect: Dialect;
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

/**
 * The key of `app.migrate` for a row that stays as it was read until the
 * transaction ends, as `@afora/core` names it: in `capabilities`, in the
 * query of a `findOne`, and in the options of the `transaction` it is read in.
 */
const HELD_ROW: unique symbol = Symbol.for("afora.repository.heldRow") as never;

/** The sessions of Drizzle over a driver that runs no transaction. */
const WITHOUT_TRANSACTIONS = new Set<unknown>([
	"NeonHttpSession",
	"PgRemoteSession",
	"PrismaPgSession",
	"SQLiteDOSession",
	"XataHttpSession",
]);

/**
 * Whether a transaction of `exec` holds a row it read: by `FOR NO KEY
 * UPDATE` on Postgres, which still lets rows that refer to it be inserted,
 * and on synchronous SQLite as nothing else runs meanwhile.
 */
function holdsRows(exec: Executor): boolean {
	if (exec.resultKind === "async") return false;
	const session = exec.session?.constructor;
	return !WITHOUT_TRANSACTIONS.has(session?.[entityKind]);
}

/**
 * A query with the `after` of `findCursor`, the declared `index` that serves
 * it, and the `now` and `withExpired` of an entity that expires, on any
 * version of `@afora/core`. The index changes nothing: the database picks its
 * own SQL index for the `WHERE` and `ORDER BY`.
 */
type KeysetQuery = RepositoryQuery & {
	readonly after?: readonly unknown[];
	readonly index?: string;
	readonly now?: string;
	readonly withExpired?: boolean;
	readonly [HELD_ROW]?: boolean;
};

/** The key holding the expiry of the entities of `context`, on any version of `@afora/core`. */
const expiryKeyOf = (context: RepositoryContext): string | undefined =>
	(context as { readonly expiry?: { readonly key: string } }).expiry?.key;

/**
 * The provider of `drizzleProvider`: it runs transactions, reads by cursor,
 * honors expected versions, increments atomically, leaves expired records
 * out and gives the ids the database assigns (`Serial`).
 */
export type DrizzleProvider = IRepositoryProvider & {
	readonly capabilities: {
		readonly transactions: true;
		readonly keyset: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly expiry: true;
		readonly generatedIds: true;
		readonly scopes: true;
	};
};

interface Mapping {
	readonly table: DrizzleTable;
	/** The columns by data key: the key of the Drizzle table, but the schema version column under the schema key (`$v`). */
	readonly columns: Readonly<Record<string, Column>>;
	/** The key of the Drizzle table of each data key. */
	readonly property: Readonly<Record<string, string>>;
	/** The data key of the schema version, mapped to its column when the table has one. */
	readonly schemaKey: string;
	readonly postgres: boolean;
	/** What a read selects, by data key. */
	readonly selection: Readonly<Record<string, Column | SQL>>;
}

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
	const config = (
		(mapping.postgres ? pgConfigOf : sqliteConfigOf) as (
			table: never,
		) => unknown
	)(mapping.table as never) as {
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

/**
 * What a read of `column` selects on SQLite. Drizzle names the columns of one
 * table without it, and SQLite reads a quoted name no column has as a text:
 * `"mood"` would give the value "mood" in every row. With its table, a column
 * that is missing is an error, as on Postgres. It is written once, as every
 * read uses it, and a `numeric` read as a `bigint` comes as text, as Drizzle
 * reads it: the driver would round it.
 */
function qualified(column: Column, dialect: Dialect): SQL {
	const name = `${quote(getTableName(column.table))}.${quote(columnNameOf(column, dialect))}`;
	return sql
		.raw(
			column.columnType === "SQLiteNumericBigInt"
				? `cast(${name} as text)`
				: name,
		)
		.mapWith(column);
}

function mappingOf(settings: Settings, context: RepositoryContext): Mapping {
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
	if (cached && cached.schemaKey === schemaKey) return cached;
	const declared = getTableColumns(table) as Record<string, Column>;
	if (!declared.id)
		invalid(`The table of "${context.name}" has no "id" column.`);
	const version = versionPropertyOf(declared, settings.schemaVersionColumn);
	const columns: Record<string, Column> = {};
	const property: Record<string, string> = {};
	for (const [key, column] of Object.entries(declared)) {
		const dataKey = key === version ? schemaKey : key;
		columns[dataKey] = column;
		property[dataKey] = key;
	}
	const postgres = Object.values(declared).some((column) =>
		column.columnType.startsWith("Pg"),
	);
	const mapping: Mapping = {
		table,
		columns,
		property,
		schemaKey,
		postgres,
		selection: Object.fromEntries(
			Object.entries(columns).map(([key, column]) => [
				key,
				postgres
					? readOf(column, settings.json)
					: qualified(column, settings.dialect),
			]),
		),
	};
	settings.mappings.set(table, mapping);
	return mapping;
}

function columnOf(mapping: Mapping, key: string): Column {
	const column = mapping.columns[key];
	if (!column) badQuery(`"${key}" is not a column of the table.`);
	return column;
}

const isMissing = (value: unknown): value is null | undefined =>
	value === undefined || value === null;

/** A stored value to what the column takes. */
function toColumn(column: Column, value: unknown): unknown {
	if (isMissing(value)) return null;
	if (column.dataType === "date" && typeof value === "string")
		return new Date(value);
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
	return row;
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

/** Whether a row can hold `value` in `column`: not a number out of the range of its integer type. */
function canHold(column: Column, value: unknown): boolean {
	const bits = INTEGER_BITS[column.columnType];
	if (
		bits === undefined ||
		(typeof value !== "number" && typeof value !== "bigint")
	)
		return true;
	const limit = 2 ** (bits - 1);
	return value >= -limit && value < limit;
}

/** The row of `id`: none when the column cannot hold it. */
const isRow = (column: Column, id: string | number): SQL =>
	canHold(column, id) ? eq(column, id) : sql`1 = 0`;

function conditionOf(column: Column, condition: unknown): SQL {
	// A missing value (`undefined` or `null`), also inside `in`, matches no row,
	// and neither does one the column cannot hold.
	if (!isIn(condition))
		return isMissing(condition) || !canHold(column, condition)
			? sql`1 = 0`
			: eq(column, toColumn(column, condition));
	const present = condition.in
		.filter((value) => !isMissing(value) && canHold(column, value))
		.map((value) => toColumn(column, value));
	return present.length > 0 ? inArray(column, present) : sql`1 = 0`;
}

/**
 * Whether `value` is of the type the column holds. A SQL engine may coerce
 * (`"1"` equals the integer 1), so the tenant of a call is compared as
 * itself or not at all.
 */
function fits(column: Column, value: unknown): boolean {
	if (column.dataType === "string") return typeof value === "string";
	if (column.dataType === "number" || column.dataType === "bigint")
		return typeof value === "number" && Number.isFinite(value);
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

function whereOf(
	mapping: Mapping,
	context: RepositoryContext,
	query: KeysetQuery = {},
): SQL | undefined {
	const parts: (SQL | undefined)[] = [];
	const scope = context.scope?.key;
	for (const [key, condition] of Object.entries(query.where ?? {})) {
		const column = columnOf(mapping, key);
		parts.push(
			key === scope
				? scopeConditionOf(mapping, column, strictly(column, condition))
				: conditionOf(column, condition),
		);
	}
	const deleted = mapping.columns.deletedAt;
	if (deleted && query.withDeleted !== true) parts.push(isNull(deleted));
	const expiry = expiryKeyOf(context);
	if (expiry !== undefined && query.withExpired !== true) {
		// Alive while the date is missing or later than now; an ISO 8601 text
		// column compares as text, a timestamp column as a date.
		const column = columnOf(mapping, expiry);
		const now = query.now ?? new Date().toISOString();
		parts.push(or(isNull(column), gt(column, toColumn(column, now))));
	}
	return and(...parts);
}

/**
 * `column` equals the text `value`, and byte for byte: on Postgres as text in the
 * collation "C" (so `citext` and a nondeterministic collation compare
 * exactly), on SQLite in the binary collation (so `NOCASE` does). A uuid
 * column and any other value are compared as `eq` does.
 */
function exactly(mapping: Mapping, column: Column, value: unknown): SQL {
	if (!fits(column, value)) return sql`1 = 0`;
	// A uuid is equal by value, whatever the case of its text.
	if (typeof value !== "string" || column.getSQLType() === "uuid")
		return eq(column, toColumn(column, value));
	// The plain equality first, which an index of the column serves.
	return and(
		eq(column, value),
		mapping.postgres
			? sql`CAST(${column} AS text) COLLATE "C" = ${value}`
			: sql`${column} = ${value} COLLATE BINARY`,
	) as SQL;
}

/** A text column compared bytewise on Postgres, whose default collation is the database's. */
function collate(mapping: Mapping, column: Column): SQL {
	return mapping.postgres && /^Pg(Text|Varchar|Char)/.test(column.columnType)
		? sql`${column} COLLATE "C"`
		: sql`${column}`;
}

/**
 * Ascending puts missing values first and descending last, strings compare by
 * code point (`COLLATE "C"` on Postgres, the binary collation of SQLite) and
 * ties keep insertion order (`rowid` on SQLite; on Postgres, which has no
 * stable physical order, by id, which is insertion order for UUID v7 ids).
 */
function orderOf(mapping: Mapping, query: RepositoryQuery): SQL[] {
	const order: SQL[] = [];
	for (const { key, direction = "asc" } of query.orderBy ?? []) {
		const column = columnOf(mapping, key);
		const collated = collate(mapping, column);
		order.push(
			direction === "desc"
				? sql`${collated} DESC NULLS LAST`
				: sql`${collated} ASC NULLS FIRST`,
		);
	}
	order.push(
		mapping.postgres ? collate(mapping, columnOf(mapping, "id")) : sql`rowid`,
	);
	return order;
}

/**
 * `column` compared with a value by `operator`, strings by code point as in
 * `orderOf`. Every value it holds is on one side of a number out of its range.
 */
function compare(
	mapping: Mapping,
	column: Column,
	operator: ">" | "<",
	value: unknown,
): SQL {
	if (!canHold(column, value)) {
		const beyond = value as number | bigint;
		return (operator === "<" ? beyond > 0 : beyond < 0)
			? isNotNull(column)
			: sql`1 = 0`;
	}
	const bound = sql.param(toColumn(column, value), column);
	return operator === ">"
		? sql`${collate(mapping, column)} > ${bound}`
		: sql`${collate(mapping, column)} < ${bound}`;
}

/**
 * The rows strictly after the position `query.after` in `query.orderBy`, one
 * value for each order: a row is after it when, for some order, it equals the
 * position on every order before and comes later on that one. A missing value
 * is first when ascending and last when descending, as `orderOf` sorts it.
 */
function keysetOf(mapping: Mapping, query: KeysetQuery): SQL | undefined {
	const { after, orderBy = [] } = query;
	if (after === undefined) return undefined;
	if (after.length !== orderBy.length)
		badQuery("Expected one value of after for each order.");
	const branches: (SQL | undefined)[] = [];
	const equal: SQL[] = [];
	orderBy.forEach(({ key, direction = "asc" }, index) => {
		const column = columnOf(mapping, key);
		const value = after[index];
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
		equal.push(equality(column, value));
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
	dialect?: Dialect,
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
					if (names.some((name) => storedNameOf(name, true) === named))
						return key;
				}
			}
			return "id";
		}
	}
	return undefined;
}

/** Runs `work` in its turn. */
type Guard = <Result>(work: () => Promise<Result>) => Promise<Result>;

/** `transaction` of a provider. */
type Transaction = NonNullable<IRepositoryProvider["transaction"]>;

/** One executor (a database or a transaction) as an `IRepositoryProvider`. */
function providerOver(
	settings: Settings,
	exec: Executor,
	hooks: {
		/** Runs an operation in its turn. */
		guard: Guard;
		transaction: IRepositoryProvider["transaction"];
	},
): IRepositoryProvider {
	const select = async (
		context: RepositoryContext,
		query: KeysetQuery,
		one: boolean,
	): Promise<RepositoryData[]> => {
		const mapping = mappingOf(settings, context);
		const limit = one ? Math.min(query.limit ?? 1, 1) : query.limit;
		if (limit === 0) return [];
		let builder = exec
			.select(mapping.selection)
			.from(mapping.table)
			.where(and(whereOf(mapping, context, query), keysetOf(mapping, query)))
			.orderBy(...orderOf(mapping, query));
		if (limit !== undefined || query.offset)
			builder = builder.limit(limit ?? NO_LIMIT);
		if (query.offset) builder = builder.offset(query.offset);
		// Synchronous SQLite has one connection, which the transaction holds.
		if (query[HELD_ROW] === true && mapping.postgres)
			builder = builder.for("no key update");
		return ((await builder) as Record<string, unknown>[]).map(dataFromRow);
	};

	/** Throws when another row holds a unique value of `data`. */
	const assertUnique = async (
		context: RepositoryContext,
		mapping: Mapping,
		data: RepositoryData,
		own: boolean,
	): Promise<void> => {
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
			const [found] = await exec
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
	const guarded = <Result>(
		context: RepositoryContext,
		operation: string,
		work: () => Promise<Result>,
	): Promise<Result> =>
		shielded(context.name, operation, () => hooks.guard(work));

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
			// As the reads select it: a JSON column is read once.
			selected: mapping.selection[scope.key] ?? column,
			guard: fits(column, value) ? eq(column, value) : sql`1 = 0`,
			refuses: (stored: unknown) => stored !== value,
			mismatch: (id: string | number) =>
				new TenantMismatch({
					source: context.name,
					details: { key: scope.key, id },
				}),
		};
	};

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
		}
		for (const [key, delta] of Object.entries(deltas)) {
			const column = mapping.columns[key];
			if (!column)
				invalid(`"${key}" has no column in the table of "${context.name}".`);
			changes[mapping.property[key] as string] =
				sql`coalesce(${column}, 0) + ${delta}`;
		}
		return changes;
	};

	return {
		capabilities: Object.freeze({
			transactions: true,
			keyset: true,
			versioning: true,
			atomic: true,
			expiry: true,
			generatedIds: true,
			scopes: true,
			[HELD_ROW]: holdsRows(exec),
		}),
		findOne: (context, query = {}) =>
			guarded(
				context,
				"findOne",
				async () => (await select(context, query, true))[0],
			),
		findMany: (context, query = {}) =>
			guarded(context, "findMany", () => select(context, query, false)),
		count: (context, query = {}) =>
			guarded(context, "count", async () => {
				const mapping = mappingOf(settings, context);
				const [found] = await exec
					.select({ total: sql<number>`count(*)` })
					.from(mapping.table)
					.where(whereOf(mapping, context, { ...query, limit: undefined }));
				return Number(found?.total ?? 0);
			}),
		insert: (context, data) =>
			guarded(context, "insert", async () => {
				const mapping = mappingOf(settings, context);
				const row = dataOf(mapping, data);
				await assertUnique(context, mapping, data, false);
				if (data.id === undefined) {
					// The database assigns the id (an auto-increment, serial or
					// identity column): the row goes without one.
					delete row[mapping.property.id as string];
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
				throw new RepositoryConcurrencyConflict({
					source: context.name,
					details: {
						id: data.id as string,
						expected: expected as number,
						...(typeof stored.version === "number"
							? { actual: stored.version }
							: {}),
					},
				});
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
									toColumn(
										expiryColumn,
										options.now ?? new Date().toISOString(),
									),
								),
							);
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
				if (mapping.postgres && context.unique.some((key) => key !== "id")) {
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
		remove: (context, id, options = {}) =>
			guarded(context, "remove", async () => {
				const mapping = mappingOf(settings, context);
				const column = columnOf(mapping, "id");
				const tenant = tenantOf(context, mapping);
				const { expectedVersion: expected } = options;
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
						throw new RepositoryConcurrencyConflict({
							source: context.name,
							details: {
								id,
								expected: expected as number,
								...(typeof stored.version === "number"
									? { actual: stored.version }
									: {}),
							},
						});
					}
				}
				throw notFound(context, id);
			}),
		transaction: hooks.transaction,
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
	dialect: Dialect,
): Record<string, unknown> {
	const set: Record<string, unknown> = {};
	for (const [dataKey, column] of Object.entries(mapping.columns)) {
		const key = mapping.property[dataKey] as string;
		if (key === "id") continue;
		const kept = Object.hasOwn(changes, key) ? changes[key] : column;
		set[key] =
			sql`CASE WHEN ${fresh} THEN ${kept} ELSE excluded.${sql.identifier(columnNameOf(column, dialect))} END`;
	}
	return set;
}

/** One executor, and how a transaction begins over it. */
interface Connection {
	readonly exec: Executor;
	/** Runs `work` in a transaction, or in a savepoint of the current one. */
	transaction<Result>(
		work: (inner: Connection) => Promise<Result>,
	): Promise<Result>;
	/** Whether the database ended the transaction it is in. */
	over(): boolean;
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
 * `BEGIN` and `SAVEPOINT`.
 */
function manualConnection(
	db: Executor,
	/** Of the transaction it is in: why a savepoint of it could not be undone. */
	broken?: { by?: { readonly error: unknown } },
	start: SQL = sql`BEGIN`,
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
			await statement(root ? start : sql.raw(`SAVEPOINT ${name}`));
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
	if (failures.length === 0 || typeof exec.execute !== "function") return;
	try {
		await exec.execute(sql`SELECT 1`);
	} catch (aborted) {
		// The first error of the database is the one that aborted it.
		const first = failures.find(
			(error) => !(error instanceof Exception) || refusedByDatabase.has(error),
		);
		throw first ?? aborted;
	}
}

const assertOpen = (scope: Scope): void => {
	if (!scope.alive() || scope.connection.over()) throw hasEnded();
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
	work: () => Promise<Result>,
): Promise<Result> {
	assertOpen(at);
	return at.turns[kind](async () => {
		if (at.connection.over()) throw hasEnded();
		try {
			return await work();
		} catch (error) {
			// What runs alone has undone by now what it wrote.
			if (kind === "share") at.failures.push(error);
			throw error;
		}
	});
}

function scoped(settings: Settings, scope: Scope): IRepositoryProvider {
	return providerOver(settings, scope.connection.exec, {
		guard: async (work) => runAt(innermost(scope), "share", work),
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
 * runs in that transaction, whose connection it is.
 */
function singleConnection(
	settings: Settings,
	db: Executor,
): { readonly provider: IRepositoryProvider; readonly turn: Turn } {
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
	const begin = transactionsOver(settings, connection, turns);
	// It takes its turn to write before it reads: SQLite refuses at once the
	// write of one that read before another process wrote.
	const beginHolding = transactionsOver(
		settings,
		manualConnection(db, undefined, sql`BEGIN IMMEDIATE`),
		turns,
	);
	const provider = providerOver(settings, db, {
		guard: async (work) => {
			const at = joined();
			return at === undefined ? turns.share(work) : runAt(at, "share", work);
		},
		transaction: async (run, options?: { readonly [HELD_ROW]?: boolean }) => {
			const at = joined();
			if (at === undefined)
				return options?.[HELD_ROW] === true ? beginHolding(run) : begin(run);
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

function isSyncSqlite(db: Executor): boolean {
	return db.resultKind === "sync";
}

/**
 * A repository provider over a Drizzle database (SQLite or Postgres) and the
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
	const settings: Settings = {
		tables,
		schemaVersionColumn: options.schemaVersionColumn ?? SCHEMA_VERSION_COLUMN,
		mappings: new WeakMap(),
		json: jsonReaderOf(db),
		dialect: (db as Executor).dialect,
	};
	const single = isSyncSqlite(db) ? singleConnection(settings, db) : undefined;
	const provider =
		single?.provider ??
		providerOver(settings, db, {
			guard: (work) => work(),
			transaction: transactionsOver(settings, connectionOf(db), undefined),
		});
	if (migrations === undefined) return provider as DrizzleProvider;
	const turn: Turn = single?.turn ?? ((_, work) => work());
	// A file is applied later by drizzle-kit, which keeps its own history.
	return Object.assign(provider, {
		migrate: migrateOf(settings, db, migrations, turn),
		...(migrations === "apply" ? { journal: journalOf(db, turn) } : {}),
	}) as DrizzleProvider;
}
