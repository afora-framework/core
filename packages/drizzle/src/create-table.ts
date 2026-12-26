import { InvalidRepositoryDeclaration } from "@afora/core";
import {
	type Column,
	getTableColumns,
	getTableName,
	is,
	SQL,
	sql,
} from "drizzle-orm";
import { getTableConfig as pgConfigOf } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteConfigOf } from "drizzle-orm/sqlite-core";
import { uniqueNameOf } from "./names";
import type { DrizzleTable } from "./provider";
import { searchStatementsOf } from "./words";

/** The part of a Drizzle dialect the DDL needs; that of the database, for its `casing`. */
export interface DdlDialect {
	readonly casing?: {
		getColumnCasing(column: Column): string;
		/** The name of a column declared as `key` alone. */
		readonly convert?: (key: string) => string;
	};
	sqlToQuery(query: SQL, source?: "indexes"): { readonly sql: string };
}

/** A key of an index: a column (with its order, on Postgres) or an expression. */
interface IndexKey {
	readonly name: string;
	readonly indexConfig?: {
		readonly order?: "asc" | "desc";
		readonly nulls?: "first" | "last";
		readonly opClass?: string;
	};
}

/** What `getTableConfig` gives of a table, in either dialect. */
interface TableConfig {
	readonly name: string;
	readonly schema?: string;
	readonly columns: readonly Column[];
	readonly indexes: readonly {
		readonly config: {
			readonly name?: string;
			readonly unique?: boolean;
			readonly columns: readonly (IndexKey | SQL)[];
			readonly method?: string;
			readonly with?: Readonly<Record<string, unknown>>;
			readonly where?: SQL;
		};
	}[];
	readonly foreignKeys: readonly {
		readonly onUpdate?: string;
		readonly onDelete?: string;
		reference(): {
			readonly name?: string;
			readonly columns: readonly Column[];
			readonly foreignTable: DrizzleTable;
			readonly foreignColumns: readonly Column[];
		};
	}[];
	readonly checks: readonly { readonly name: string; readonly value: SQL }[];
	readonly primaryKeys: readonly {
		readonly name?: string;
		readonly columns: readonly Column[];
	}[];
	readonly uniqueConstraints: readonly {
		readonly columns: readonly Column[];
		readonly nullsNotDistinct?: boolean;
		getName(): string | undefined;
	}[];
	readonly policies?: readonly unknown[];
	readonly enableRLS?: boolean;
}

/** The members of a column the DDL reads that `Column` does not declare for every dialect. */
interface ColumnDetails {
	readonly autoIncrement?: boolean;
	readonly baseColumn?: Column;
	readonly enum?: { readonly enumName?: string };
	readonly generated?: {
		readonly as: SQL | string | (() => SQL);
		readonly mode?: "virtual" | "stored";
	};
	readonly generatedIdentity?: {
		readonly type: "always" | "byDefault";
		readonly sequenceName?: string;
		readonly sequenceOptions?: Readonly<Record<string, unknown>>;
	};
	readonly uniqueType?: string;
}

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: { reason },
	});
}

/** A SQL identifier. */
export const quote = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

const text = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const configOf = (table: DrizzleTable, postgres: boolean): TableConfig =>
	(postgres
		? pgConfigOf(table)
		: sqliteConfigOf(table)) as unknown as TableConfig;

/** Whether the columns of `table` are those of Postgres. */
export const isPostgresTable = (columns: readonly Column[]): boolean =>
	columns.some((column) => column.columnType.startsWith("Pg"));

/** The schema a Postgres table is declared in (`pgSchema`), if any. */
export const schemaOf = (
	table: DrizzleTable,
	postgres: boolean,
): string | undefined => configOf(table, postgres).schema;

/** The tables the foreign keys of `table` point to, itself included. */
export const referencedTablesOf = (
	table: DrizzleTable,
	postgres: boolean,
): DrizzleTable[] =>
	configOf(table, postgres).foreignKeys.map(
		(key) => key.reference().foreignTable,
	);

/** The SQL name of a column, by the `casing` of the database when it declares none. */
export const columnNameOf = (column: Column, dialect: DdlDialect): string =>
	dialect.casing?.getColumnCasing(column) ?? column.name;

/** An expression with its values written in, since DDL binds none. */
const expressionOf = (value: SQL, dialect: DdlDialect): string =>
	dialect.sqlToQuery(sql`${value}`.inlineParams(), "indexes").sql;

/** A default as the column stores it, as an SQL literal. */
export function defaultOf(
	table: string,
	column: Column,
	dialect: DdlDialect,
	postgres: boolean,
): string {
	const expression = (value: SQL): string => expressionOf(value, dialect);
	if (is(column.default, SQL)) return expression(column.default);
	if (column.default === null) return "NULL";
	const stored: unknown = column.mapToDriverValue(column.default);
	if (is(stored, SQL)) return expression(stored);
	if (typeof stored === "bigint") return String(stored);
	if (typeof stored === "number")
		return Number.isFinite(stored) ? String(stored) : text(String(stored));
	if (typeof stored === "boolean")
		return postgres ? String(stored) : stored ? "1" : "0";
	if (typeof stored === "string") return text(stored);
	if (stored instanceof Date) return text(stored.toISOString());
	if (stored instanceof Uint8Array) {
		const hex = [...stored]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("");
		return postgres ? `'\\x${hex}'` : `X'${hex}'`;
	}
	if (typeof stored === "object" && stored !== null)
		return text(JSON.stringify(stored));
	return invalid(
		`The default of the column "${column.name}" of the table "${table}" has no SQL literal: give it as sql, or create the table with a migration of your own.`,
	);
}

/** An index of a table, as declared or as the database has it. */
export interface TableIndex {
	readonly name: string;
	readonly unique: boolean;
	/** Whether it leaves rows out (`WHERE`), so it makes no key unique. */
	readonly partial: boolean;
	/** The SQL names of its columns, `null` for an expression. */
	readonly columns: readonly (string | null)[];
	/** `inline` is one SQLite made for a `UNIQUE` of `CREATE TABLE`. */
	readonly kind: "index" | "constraint" | "primary" | "inline";
}

/** The indexes `createStatementsOf` gives `table`, but that of its primary key. */
export function declaredIndexesOf(
	table: DrizzleTable,
	dialect: DdlDialect,
	postgres: boolean,
): TableIndex[] {
	const config = configOf(table, postgres);
	const nameOf = (column: Column): string => columnNameOf(column, dialect);
	const kind = postgres ? "constraint" : "index";
	return [
		...config.columns
			.filter((column) => column.isUnique)
			.map(
				(column) =>
					({
						name: column.uniqueName as string,
						unique: true,
						partial: false,
						columns: [nameOf(column)],
						kind,
					}) as const,
			),
		...config.uniqueConstraints.map((constraint) => {
			const columns = constraint.columns.map(nameOf);
			return {
				name: constraint.getName() ?? uniqueNameOf(config.name, columns),
				unique: true,
				partial: false,
				columns,
				kind,
			} as const;
		}),
		...config.indexes.map(({ config: index }) => {
			const columns = index.columns.map((key) =>
				is(key, SQL) ? null : keyNameOf(key, config.columns, dialect),
			);
			return {
				name: index.name ?? indexNameOf(config.name, columns),
				unique: index.unique === true,
				partial: index.where !== undefined,
				columns,
				kind: "index",
			} as const;
		}),
	];
}

/** The column a key of an index stands for, which has the casing. */
function keyNameOf(
	key: IndexKey,
	columns: readonly Column[],
	dialect: DdlDialect,
): string {
	const column = columns.find((each) => each.name === key.name);
	return column === undefined ? key.name : columnNameOf(column, dialect);
}

/** The name drizzle-kit gives an index that declares none. */
const indexNameOf = (
	table: string,
	columns: readonly (string | null)[],
): string =>
	`${table}_${columns.map((column) => column ?? "expression").join("_")}_index`;

/** The statement that creates `index`, one of `config`. */
function indexStatementOf(
	config: TableConfig,
	index: TableConfig["indexes"][number]["config"],
	dialect: DdlDialect,
	postgres: boolean,
): string {
	const { name } = config;
	const keys = index.columns.map((key) =>
		is(key, SQL)
			? expressionOf(key, dialect)
			: `${quote(keyNameOf(key, config.columns, dialect))}${postgres ? orderOf(key) : ""}`,
	);
	const label =
		index.name ??
		indexNameOf(
			name,
			index.columns.map((key) =>
				is(key, SQL) ? null : keyNameOf(key, config.columns, dialect),
			),
		);
	const using = postgres ? ` USING ${index.method ?? "btree"}` : "";
	const settings = Object.entries(index.with ?? {});
	const storage =
		settings.length === 0
			? ""
			: ` WITH (${settings.map(([key, value]) => `${key}=${value}`).join(", ")})`;
	const where =
		index.where === undefined
			? ""
			: ` WHERE ${expressionOf(index.where, dialect)}`;
	return `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${quote(label)} ON ${quote(name)}${using} (${keys.join(", ")})${storage}${where};`;
}

/** The statements that create the indexes of `table` with one of `names`. */
export function indexStatementsOf(
	table: DrizzleTable,
	names: ReadonlySet<string>,
	dialect: DdlDialect,
	postgres: boolean,
): string[] {
	const config = configOf(table, postgres);
	return config.indexes
		.filter(({ config: { name } }) => name !== undefined && names.has(name))
		.map(({ config: index }) =>
			indexStatementOf(config, index, dialect, postgres),
		);
}

/**
 * The DDL that creates `tables` (of one dialect) as Drizzle declares them:
 * each table with its columns, primary key, unique and check constraints,
 * then the indexes, then, on Postgres, the foreign keys, so that tables may
 * point to each other in any order. The names of constraints and indexes are
 * those drizzle-kit gives, which `migrate` looks for later.
 *
 * Nothing in it drops or replaces what exists: over a table that is there,
 * `CREATE TABLE` fails. What a table needs beyond itself (a Postgres schema,
 * an enum type, row level security) is refused instead of left out.
 */
export function createStatementsOf(
	tables: readonly DrizzleTable[],
	dialect: DdlDialect,
	postgres: boolean,
): string[] {
	const created: string[] = [];
	const indexes: string[] = [];
	const foreignKeys: string[] = [];
	const nameOf = (column: Column): string => columnNameOf(column, dialect);
	const list = (columns: readonly Column[]): string =>
		columns.map((column) => quote(nameOf(column))).join(", ");
	const expression = (value: SQL): string => expressionOf(value, dialect);

	const columnOf = (table: string, column: Column, alone: boolean): string => {
		const details = column as unknown as ColumnDetails;
		let base = details;
		while (base.baseColumn !== undefined)
			base = base.baseColumn as unknown as ColumnDetails;
		if (postgres && base.enum?.enumName !== undefined)
			invalid(
				`The column "${column.name}" of the table "${table}" is of the enum type "${base.enum.enumName}", which createTables does not create: create the table with drizzle-kit, or a migration of your own.`,
			);
		const parts = [quote(nameOf(column)), column.getSQLType()];
		if (alone) parts.push("PRIMARY KEY");
		if (alone && details.autoIncrement === true) parts.push("AUTOINCREMENT");
		if (column.default !== undefined)
			parts.push(`DEFAULT ${defaultOf(table, column, dialect, postgres)}`);
		const { generated, generatedIdentity: identity } = details;
		if (generated !== undefined) {
			const as =
				typeof generated.as === "function" ? generated.as() : generated.as;
			const mode = postgres ? "stored" : (generated.mode ?? "virtual");
			parts.push(
				`GENERATED ALWAYS AS (${is(as, SQL) ? expression(as) : as}) ${mode.toUpperCase()}`,
			);
		}
		if (column.notNull) parts.push("NOT NULL");
		if (identity !== undefined) {
			const options = identityOptionsOf(
				identity.sequenceName,
				identity.sequenceOptions,
			);
			parts.push(
				`GENERATED ${identity.type === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY${options}`,
			);
		}
		if (postgres && column.isUnique)
			parts.push(
				`CONSTRAINT ${quote(column.uniqueName as string)} UNIQUE${details.uniqueType === "not distinct" ? " NULLS NOT DISTINCT" : ""}`,
			);
		return parts.join(" ");
	};

	for (const table of tables) {
		const config = configOf(table, postgres);
		const { name } = config;
		if (config.schema !== undefined)
			invalid(
				`The table "${name}" is in the schema "${config.schema}", and createTables creates tables in the current one only: create it with drizzle-kit, or a migration of your own.`,
			);
		if (config.enableRLS === true || (config.policies?.length ?? 0) > 0)
			invalid(
				`The table "${name}" has row level security, which createTables does not create: create it with drizzle-kit, or a migration of your own.`,
			);
		const own = quote(name);
		// A key of one column is written on it; with two or more, on the table.
		const composite = config.primaryKeys.filter(
			(key) => key.columns.length > 1,
		);
		const alone = new Set<string>(
			config.primaryKeys
				.filter((key) => key.columns.length === 1)
				.map((key) => (key.columns[0] as Column).name),
		);
		const lines = config.columns.map((column) =>
			columnOf(name, column, column.primary || alone.has(column.name)),
		);
		for (const key of composite) {
			const label =
				key.name ?? `${name}_${key.columns.map(nameOf).join("_")}_pk`;
			lines.push(
				`CONSTRAINT ${quote(label)} PRIMARY KEY (${list(key.columns)})`,
			);
		}
		const unique = (label: string, columns: readonly Column[]) =>
			indexes.push(
				`CREATE UNIQUE INDEX ${quote(label)} ON ${own} (${list(columns)});`,
			);
		// As drizzle-kit does: a constraint on Postgres (above), an index on SQLite.
		if (!postgres)
			for (const column of config.columns)
				if (column.isUnique) unique(column.uniqueName as string, [column]);
		for (const constraint of config.uniqueConstraints) {
			const label =
				constraint.getName() ??
				uniqueNameOf(name, constraint.columns.map(nameOf));
			if (!postgres) unique(label, constraint.columns);
			else
				lines.push(
					`CONSTRAINT ${quote(label)} UNIQUE${constraint.nullsNotDistinct === true ? " NULLS NOT DISTINCT" : ""} (${list(constraint.columns)})`,
				);
		}
		for (const check of config.checks)
			lines.push(
				`CONSTRAINT ${quote(check.name)} CHECK (${expression(check.value)})`,
			);
		for (const key of config.foreignKeys) {
			const reference = key.reference();
			const target = configOf(reference.foreignTable, postgres);
			const label =
				reference.name ??
				`${[name, ...reference.columns.map(nameOf), target.name, ...reference.foreignColumns.map(nameOf)].join("_")}_fk`;
			const targetName =
				target.schema === undefined
					? quote(target.name)
					: `${quote(target.schema)}.${quote(target.name)}`;
			const actions = [
				key.onDelete === undefined ? "" : ` ON DELETE ${key.onDelete}`,
				key.onUpdate === undefined ? "" : ` ON UPDATE ${key.onUpdate}`,
			].join("");
			const constraint = `CONSTRAINT ${quote(label)} FOREIGN KEY (${list(reference.columns)}) REFERENCES ${targetName} (${list(reference.foreignColumns)})${actions}`;
			if (postgres) foreignKeys.push(`ALTER TABLE ${own} ADD ${constraint};`);
			else lines.push(constraint);
		}
		created.push(`CREATE TABLE ${own} (\n\t${lines.join(",\n\t")}\n);`);

		for (const { config: index } of config.indexes)
			indexes.push(indexStatementOf(config, index, dialect, postgres));
	}
	const searches = postgres
		? []
		: tables.flatMap((table) =>
				searchStatementsOf(table, getTableColumns(table), dialect),
			);
	return [...created, ...indexes, ...foreignKeys, ...searches];
}

/**
 * The operator class and the order of a key of a Postgres index. The
 * operator class of an index of `drizzleTableOf` holds its collation and its
 * whole order (`COLLATE "C" ASC NULLS FIRST`), which is not written twice.
 */
function orderOf(key: IndexKey): string {
	const { order = "asc", nulls, opClass } = key.indexConfig ?? {};
	const operator = opClass === undefined ? "" : ` ${opClass}`;
	if (/\s(ASC|DESC|NULLS (FIRST|LAST))$/i.test(operator)) return operator;
	const direction = order === "desc" ? " DESC" : "";
	// What Postgres does without it: last ascending, first descending.
	const usual = order === "desc" ? "first" : "last";
	return nulls === undefined || nulls === usual
		? `${operator}${direction}`
		: `${operator}${direction} NULLS ${nulls.toUpperCase()}`;
}

/** The sequence of an identity column: what is declared, Postgres giving the rest. */
function identityOptionsOf(
	name: string | undefined,
	options: Readonly<Record<string, unknown>> = {},
): string {
	const parts = name === undefined ? [] : [`SEQUENCE NAME ${quote(name)}`];
	for (const [key, words] of [
		["increment", "INCREMENT BY"],
		["minValue", "MINVALUE"],
		["maxValue", "MAXVALUE"],
		["startWith", "START WITH"],
		["cache", "CACHE"],
	] as const)
		if (options[key] !== undefined) parts.push(`${words} ${options[key]}`);
	if (options.cycle === true) parts.push("CYCLE");
	return parts.length === 0 ? "" : ` (${parts.join(" ")})`;
}

/** The SQL name of a table, with its schema when it declares one. */
export const labelOf = (table: DrizzleTable, postgres: boolean): string => {
	const schema = schemaOf(table, postgres);
	return schema === undefined
		? getTableName(table)
		: `${schema}.${getTableName(table)}`;
};
