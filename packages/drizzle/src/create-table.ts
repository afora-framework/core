import { InvalidRepositoryDeclaration } from "@afora/core";
import {
	type Column,
	getTableColumns,
	getTableName,
	is,
	SQL,
	sql,
} from "drizzle-orm";
import { dialectOfColumns, dialectOfTable, type SqlDialect } from "./dialect";
import { uniqueNameOf } from "./names";
import type { DrizzleTable } from "./provider";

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
export interface TableConfig {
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

/** The schema a Postgres table is declared in (`pgSchema`), if any. */
export const schemaOf = (table: DrizzleTable): string | undefined =>
	dialectOfTable(table).tableConfig(table).schema;

/** The tables the foreign keys of `table` point to, itself included. */
export const referencedTablesOf = (table: DrizzleTable): DrizzleTable[] =>
	dialectOfTable(table)
		.tableConfig(table)
		.foreignKeys.map((key) => key.reference().foreignTable);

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
): string {
	const own = dialectOfColumns([column]);
	const text = own.literal;
	const expression = (value: SQL): string => expressionOf(value, dialect);
	if (is(column.default, SQL)) return expression(column.default);
	if (column.default === null) return "NULL";
	const stored: unknown = column.mapToDriverValue(column.default);
	if (is(stored, SQL)) return expression(stored);
	if (typeof stored === "bigint") return String(stored);
	if (typeof stored === "number")
		return Number.isFinite(stored) ? String(stored) : text(String(stored));
	if (typeof stored === "boolean") return own.booleanLiteral(stored);
	if (typeof stored === "string") return text(stored);
	if (stored instanceof Date) return text(stored.toISOString());
	if (stored instanceof Uint8Array) {
		const hex = [...stored]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("");
		return own.bytesLiteral(hex);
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
): TableIndex[] {
	const own = dialectOfTable(table);
	const config = own.tableConfig(table);
	const nameOf = (column: Column): string => columnNameOf(column, dialect);
	const kind = own.uniqueConstraints ? "constraint" : "index";
	return [
		...config.columns
			.filter((column) => column.isUnique)
			.map(
				(column) =>
					({
						name: own.madeName(column.uniqueName as string),
						unique: true,
						partial: false,
						columns: [nameOf(column)],
						kind,
					}) as const,
			),
		...config.uniqueConstraints.map((constraint) => {
			const columns = constraint.columns.map(nameOf);
			return {
				name: own.madeName(
					constraint.getName() ?? uniqueNameOf(config.name, columns),
				),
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
				name: own.madeName(index.name ?? indexNameOf(config.name, columns)),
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

/** The name of `index`, one of `config`, and its keys as SQL. */
function indexPartsOf(
	config: TableConfig,
	index: TableConfig["indexes"][number]["config"],
	dialect: DdlDialect,
	own: SqlDialect,
): { readonly label: string; readonly keys: string } {
	const keys = index.columns.map((key) =>
		is(key, SQL)
			? expressionOf(key, dialect)
			: `${own.quote(keyNameOf(key, config.columns, dialect))}${own.orderOf(key)}`,
	);
	const label = own.madeName(
		index.name ??
			indexNameOf(
				config.name,
				index.columns.map((key) =>
					is(key, SQL) ? null : keyNameOf(key, config.columns, dialect),
				),
			),
	);
	return { label: own.quote(label), keys: keys.join(", ") };
}

/** The statement that creates `index`, one of `config`. */
function indexStatementOf(
	config: TableConfig,
	index: TableConfig["indexes"][number]["config"],
	dialect: DdlDialect,
	own: SqlDialect,
): string {
	const { name } = config;
	const { label, keys } = indexPartsOf(config, index, dialect, own);
	const using = own.using(index.method);
	const settings = Object.entries(index.with ?? {});
	const storage =
		settings.length === 0
			? ""
			: ` WITH (${settings.map(([key, value]) => `${key}=${value}`).join(", ")})`;
	const where =
		index.where === undefined
			? ""
			: ` WHERE ${expressionOf(index.where, dialect)}`;
	return `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${label} ON ${own.quote(name)}${using} (${keys})${storage}${where};`;
}

/** The statements that create the indexes of `table` with one of `names`. */
export function indexStatementsOf(
	table: DrizzleTable,
	names: ReadonlySet<string>,
	dialect: DdlDialect,
): string[] {
	const own = dialectOfTable(table);
	const config = own.tableConfig(table);
	return config.indexes
		.filter(({ config: { name } }) => name !== undefined && names.has(name))
		.map(({ config: index }) => indexStatementOf(config, index, dialect, own));
}

/** A foreign key of a table as declared: what it is on, and its DDL. */
export interface DeclaredForeignKey {
	readonly columns: readonly string[];
	readonly target: DrizzleTable;
	/** The constraint, as `CREATE TABLE` takes it. */
	readonly constraint: string;
	/** The statement that adds it to the table. */
	readonly statement: string;
}

/** The foreign keys `table` declares. */
export function foreignKeysOf(
	table: DrizzleTable,
	dialect: DdlDialect,
): DeclaredForeignKey[] {
	const own = dialectOfTable(table);
	const { quote } = own;
	const config = own.tableConfig(table);
	const { name } = config;
	const nameOf = (column: Column): string => columnNameOf(column, dialect);
	const list = (columns: readonly Column[]): string =>
		columns.map((column) => quote(nameOf(column))).join(", ");
	return config.foreignKeys.map((key) => {
		const reference = key.reference();
		const target = own.tableConfig(reference.foreignTable);
		const label = own.madeName(
			reference.name ??
				`${[name, ...reference.columns.map(nameOf), target.name, ...reference.foreignColumns.map(nameOf)].join("_")}_fk`,
		);
		const targetName =
			target.schema === undefined
				? quote(target.name)
				: `${quote(target.schema)}.${quote(target.name)}`;
		const actions = [
			key.onDelete === undefined ? "" : ` ON DELETE ${key.onDelete}`,
			key.onUpdate === undefined ? "" : ` ON UPDATE ${key.onUpdate}`,
		].join("");
		const constraint = `CONSTRAINT ${quote(label)} FOREIGN KEY (${list(reference.columns)}) REFERENCES ${targetName} (${list(reference.foreignColumns)})${actions}`;
		return {
			columns: reference.columns.map(nameOf),
			target: reference.foreignTable,
			constraint,
			statement: `ALTER TABLE ${quote(name)} ADD ${constraint};`,
		};
	});
}

/** A unique key to write in a table besides those it declares. */
export interface MoreUnique {
	readonly name: string;
	readonly columns: readonly string[];
}

/**
 * The DDL that creates `tables` (of one dialect) as Drizzle declares them:
 * each table with its columns, primary key, unique and check constraints,
 * then the indexes, then, on Postgres and MySQL, the foreign keys, so that
 * tables may point to each other in any order. On MySQL the indexes and unique
 * keys are inside `CREATE TABLE`, and a name over 64 characters is cut with a
 * digest. The names of constraints and indexes are otherwise those drizzle-kit
 * gives, which `migrate` looks for later.
 *
 * Nothing in it drops or replaces what exists: over a table that is there,
 * `CREATE TABLE` fails. What a table needs beyond itself (a Postgres schema,
 * an enum type, row level security) is refused instead of left out.
 */
export function createStatementsOf(
	tables: readonly DrizzleTable[],
	dialect: DdlDialect,
	/** Those of a dialect with `inlineIndexes`, by table. */
	more?: ReadonlyMap<DrizzleTable, readonly MoreUnique[]>,
): string[] {
	const [first] = tables;
	if (first === undefined) return [];
	const own = dialectOfTable(first);
	const { quote } = own;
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
		if (own.enumTypes && base.enum?.enumName !== undefined)
			invalid(
				`The column "${column.name}" of the table "${table}" is of the enum type "${base.enum.enumName}", which createTables does not create: create the table with drizzle-kit, or a migration of your own.`,
			);
		const parts = [quote(nameOf(column)), column.getSQLType()];
		if (alone) parts.push("PRIMARY KEY");
		if (alone && details.autoIncrement === true) parts.push(own.autoIncrement);
		if (column.default !== undefined)
			parts.push(
				`DEFAULT ${own.defaultClause(column, defaultOf(table, column, dialect))}`,
			);
		const { generated, generatedIdentity: identity } = details;
		if (generated !== undefined) {
			const as =
				typeof generated.as === "function" ? generated.as() : generated.as;
			const mode = own.generatedMode(generated.mode);
			parts.push(
				`GENERATED ALWAYS AS (${is(as, SQL) ? expression(as) : as}) ${mode.toUpperCase()}`,
			);
		}
		if (column.notNull) parts.push("NOT NULL");
		if (identity !== undefined) {
			const options = identityOptionsOf(
				own,
				identity.sequenceName,
				identity.sequenceOptions,
			);
			parts.push(
				`GENERATED ${identity.type === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY${options}`,
			);
		}
		if (own.uniqueConstraints && column.isUnique)
			parts.push(
				`CONSTRAINT ${quote(own.madeName(column.uniqueName as string))} UNIQUE${details.uniqueType === "not distinct" ? " NULLS NOT DISTINCT" : ""}`,
			);
		return parts.join(" ");
	};

	for (const table of tables) {
		const config = own.tableConfig(table);
		const { name } = config;
		if (config.schema !== undefined)
			invalid(
				`The table "${name}" is in the schema "${config.schema}", and createTables creates tables in the current one only: create it with drizzle-kit, or a migration of your own.`,
			);
		if (config.enableRLS === true || (config.policies?.length ?? 0) > 0)
			invalid(
				`The table "${name}" has row level security, which createTables does not create: create it with drizzle-kit, or a migration of your own.`,
			);
		const written = quote(name);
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
			const label = own.madeName(
				key.name ?? `${name}_${key.columns.map(nameOf).join("_")}_pk`,
			);
			lines.push(
				`CONSTRAINT ${quote(label)} PRIMARY KEY (${list(key.columns)})`,
			);
		}
		const unique = (label: string, columns: readonly Column[]) => {
			const made = quote(own.madeName(label));
			if (own.inlineIndexes)
				lines.push(`UNIQUE KEY ${made} (${list(columns)})`);
			else
				indexes.push(
					`CREATE UNIQUE INDEX ${made} ON ${written} (${list(columns)});`,
				);
		};
		// As drizzle-kit does: a constraint on Postgres (above), an index on SQLite.
		if (!own.uniqueConstraints)
			for (const column of config.columns)
				if (column.isUnique) unique(column.uniqueName as string, [column]);
		for (const constraint of config.uniqueConstraints) {
			const label =
				constraint.getName() ??
				uniqueNameOf(name, constraint.columns.map(nameOf));
			if (!own.uniqueConstraints) unique(label, constraint.columns);
			else
				lines.push(
					`CONSTRAINT ${quote(own.madeName(label))} UNIQUE${constraint.nullsNotDistinct === true ? " NULLS NOT DISTINCT" : ""} (${list(constraint.columns)})`,
				);
		}
		for (const check of config.checks)
			lines.push(
				`CONSTRAINT ${quote(check.name)} CHECK (${expression(check.value)})`,
			);
		for (const key of foreignKeysOf(table, dialect)) {
			if (own.alterForeignKeys) foreignKeys.push(key.statement);
			else lines.push(key.constraint);
		}
		for (const { config: index } of config.indexes) {
			if (!own.inlineIndexes) {
				indexes.push(indexStatementOf(config, index, dialect, own));
				continue;
			}
			const { label, keys } = indexPartsOf(config, index, dialect, own);
			lines.push(`${index.unique ? "UNIQUE " : ""}KEY ${label} (${keys})`);
		}
		for (const unique of more?.get(table) ?? [])
			lines.push(
				`UNIQUE KEY ${quote(unique.name)} (${unique.columns.map((column) => quote(column)).join(", ")})`,
			);
		created.push(`CREATE TABLE ${written} (\n\t${lines.join(",\n\t")}\n);`);
	}
	// Empty where the search is an index of the table, made above.
	const searches = tables.flatMap((table) =>
		own.searchStatements(table, getTableColumns(table), dialect),
	);
	return [...created, ...indexes, ...foreignKeys, ...searches];
}

/** The sequence of an identity column: what is declared, Postgres giving the rest. */
function identityOptionsOf(
	{ quote }: SqlDialect,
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
export const labelOf = (table: DrizzleTable): string => {
	const schema = schemaOf(table);
	return schema === undefined
		? getTableName(table)
		: `${schema}.${getTableName(table)}`;
};
