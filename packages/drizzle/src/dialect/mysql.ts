/*
 * MySQL 8 and MariaDB 11 (#681), both under the name "mysql". It has no
 * full-text search.
 */
import { type Column, is, SQL, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	customType,
	datetime,
	double,
	getTableConfig,
	index,
	json,
	MySqlDatabase,
	mysqlTable,
	tinyint,
	uniqueIndex,
} from "drizzle-orm/mysql-core";
import type { TableConfig, TableIndex } from "../create-table";
import { readOf } from "../json-column";
import type { LanguageKind } from "../localized";
import { inOwnTransaction } from "../mysql-connection";
import { readSession } from "../mysql-session";
import { fittedNameOf } from "../names";
import type { ColumnKind } from "../table";
import type { SqlDialect } from ".";

/** The characters of a name; a longer one is an error. */
const NAME_LENGTH = 64;

/** Text compared byte for byte, trailing spaces included, as both servers name it. */
const BINARY = "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";

/** The characters of a text column of no declared length that an index takes. */
const DEFAULT_LENGTH = 255;
/** The longest text column an index takes alone: 3072 bytes, 4 a character. */
const LONGEST = 768;
const INDEX_BYTES = 3072;
const BYTES_PER_CHARACTER = 4;

/** Whether `db` is a MySQL database or a transaction of one. */
export const isMysqlDatabase = (db: unknown): boolean => is(db, MySqlDatabase);

/** A string column of `type`, which drizzle-kit writes with its collation too. */
const binary = (name: string, type: string) =>
	customType<{ data: string }>({ dataType: () => `${type} ${BINARY}` })(name);

/** What a key of an entity holds, as far as the size of its column goes. */
export interface KeyShape {
	/** `undefined` for a column of your own of a size that is not known. */
	readonly kind: ColumnKind | undefined;
	readonly format?: string | undefined;
	/** The `maxLength` of its schema, or the `length` of a column of your own. */
	readonly maxLength?: number | undefined;
	/** The characters of the longest of its choices, for an `enumOf`. */
	readonly choices?: number | undefined;
	/** Whether it is stored as the text a cipher makes. */
	readonly encrypted?: boolean;
}

/** The keys an index or a unique key is over. */
export interface KeyGroup {
	/** What it is called in a message. */
	readonly name: string;
	readonly keys: readonly string[];
	/** A key of the option `text` whose folded text ends the index. */
	readonly startsWith?: string | undefined;
}

/** The characters of the `varchar` columns; a text without one is a `longtext`. */
export interface TextLengths {
	readonly columns: ReadonlyMap<string, number>;
	/** Those of the folded text, by the key it is of. */
	readonly folded: ReadonlyMap<string, number>;
}

/**
 * The length of each text column: a key that is indexed (`listed`) is a
 * `varchar`, of its `maxLength` up to 768 characters and of 255 otherwise; any
 * other one when its `maxLength` is 255 or less. In each of `groups`, those
 * longer than 255 take what the other columns leave of the 3072 bytes. An
 * `enumOf` is a `varchar(255)`, indexed or not, or as long as its longest choice.
 */
export function textLengthsOf(
	shapes: ReadonlyMap<string, KeyShape>,
	listed: ReadonlySet<string>,
	groups: readonly KeyGroup[],
	invalid: (reason: string) => never,
): TextLengths {
	const columns = new Map<string, number>();
	for (const [key, shape] of shapes) {
		if (shape.kind !== "text" || shape.encrypted) continue;
		if (shape.format === "date-time" || shape.format === "date") continue;
		const { maxLength, choices } = shape;
		// Never the length of the longest choice, which a new one may pass.
		if (choices !== undefined && choices <= LONGEST)
			columns.set(key, Math.max(DEFAULT_LENGTH, choices));
		else if (listed.has(key))
			columns.set(
				key,
				maxLength !== undefined && maxLength <= LONGEST
					? maxLength
					: DEFAULT_LENGTH,
			);
		else if (maxLength !== undefined && maxLength <= DEFAULT_LENGTH)
			columns.set(key, maxLength);
	}

	/** The bytes the column of `key` takes of an index. */
	const bytesOf = (key: string, group: string): number => {
		const shape = shapes.get(key);
		if (shape === undefined || shape.kind === undefined) return 0;
		if (shape.kind === "integer" || shape.kind === "real") return 8;
		if (shape.kind === "boolean") return 1;
		if (shape.kind === "json")
			return invalid(
				`${group} is over "${key}", which holds JSON, and MySQL has no index on it.`,
			);
		if (shape.format === "date-time") return 8;
		if (shape.format === "date") return 10 * BYTES_PER_CHARACTER;
		const length = columns.get(key);
		if (length === undefined)
			return invalid(
				`${group} is over "${key}", which is a long text, and MySQL has no index on all of it.`,
			);
		return length * BYTES_PER_CHARACTER;
	};
	const tooLong = (group: string): never =>
		invalid(
			`${group} takes more than the 3072 bytes of an index of MySQL (4 a character): take a key out, or give one a shorter maxLength.`,
		);
	const totalOf = (keys: readonly string[], group: string) =>
		keys.reduce((total, key) => total + bytesOf(key, group), 0);

	for (const { name, keys, startsWith } of groups) {
		if (startsWith !== undefined) continue;
		const wide = keys.filter((key) => (columns.get(key) ?? 0) > DEFAULT_LENGTH);
		let total = totalOf(keys, name);
		if (total <= INDEX_BYTES) continue;
		for (const key of wide) total -= bytesOf(key, name);
		const each = Math.floor(
			(INDEX_BYTES - total) / BYTES_PER_CHARACTER / wide.length,
		);
		if (wide.length === 0 || each < DEFAULT_LENGTH) tooLong(name);
		for (const key of wide)
			columns.set(key, Math.min(columns.get(key) as number, each));
	}

	const folded = new Map<string, number>();
	for (const { name, keys, startsWith } of groups) {
		if (startsWith === undefined) continue;
		const own = columns.get(startsWith);
		if (own === undefined) continue;
		const left = Math.floor(
			(INDEX_BYTES - totalOf(keys, name)) / BYTES_PER_CHARACTER,
		);
		// Folding can double a text (`ß`), and the index takes what is left.
		if (left < Math.min(own, DEFAULT_LENGTH)) tooLong(name);
		folded.set(
			startsWith,
			Math.min(folded.get(startsWith) ?? LONGEST, 2 * own, left),
		);
	}
	return { columns, folded };
}

/** The seconds a migration waits for the one another process runs. */
const LOCK_WAIT = 3600;

/** The rows of a statement of mysql2, of a database or a transaction. */
const rowsOfQuery = async (
	// biome-ignore lint/suspicious/noExplicitAny: a database or a transaction
	db: any,
	query: SQL,
): Promise<Record<string, unknown>[]> =>
	((await db.execute(query)) as [Record<string, unknown>[]])[0];

/** The schema a name is looked up in: the one given, or the current one. */
const schemaNamed = (schema: string | undefined): SQL =>
	sql`coalesce(${schema ?? null}, database())`;

/** One migration at a time over a database, on the connection that holds the lock. */
const migrationLock: NonNullable<SqlDialect["migrationLock"]> = (db, work) =>
	inOwnTransaction(
		db,
		async (
			// biome-ignore lint/suspicious/noExplicitAny: a transaction of MySQL
			tx: any,
		) => {
			await readSession(tx);
			const name = sql`concat('afora_migrate_', md5(database()))`;
			const [row] = await rowsOfQuery(
				tx,
				sql`select get_lock(${name}, ${LOCK_WAIT}) as held`,
			);
			if (Number(row?.held) !== 1)
				throw new Error(
					"@afora/drizzle: another migration of this database still runs.",
				);
			try {
				return await work(tx);
			} finally {
				// A connection that is gone holds no lock.
				await tx.execute(sql`do release_lock(${name})`).catch(() => {});
			}
		},
	);

/** A member the provider or `migrate` asks, which they do not for MySQL yet. */
const later = (): never => {
	throw new Error("@afora/drizzle: not made for MySQL yet.");
};

/** The UTF-8 bytes of `text` in hexadecimal. */
const hexOf = (text: string): string =>
	Array.from(new TextEncoder().encode(text), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");

/** What a column of text is, by its SQL type. */
const TEXT_TYPE =
	/^(?:(?:var)?char|(?:tiny|medium|long)?text|enum|set|uuid)\b/i;

const isText = (column: Column): boolean => TEXT_TYPE.test(column.getSQLType());

/** The columns found with a collation that is not binary. */
const loose = new WeakSet<Column>();

/** A text byte for byte, whatever the character set and collation of `column`. */
const bytes = (column: Column): SQL =>
	sql`convert(${column} using utf8mb4) collate utf8mb4_0900_bin`;

/** Whether `column` is a text its own collation does not compare byte for byte. */
const needsCollation = (column: Column): boolean =>
	isText(column) &&
	(loose.has(column) || !column.getSQLType().includes(BINARY));

/**
 * `column` as a comparison or an order takes it: a text by code point. One
 * declared and stored with that collation is left alone, so that its index
 * serves.
 */
const collated = (column: Column): SQL => {
	if (!needsCollation(column)) return sql`${column}`;
	return loose.has(column)
		? bytes(column)
		: sql`${column} collate utf8mb4_0900_bin`;
};

/** Whether `value` is one a driver binds as one value, and writes no SQL of. */
const isScalar = (value: unknown): boolean =>
	value === null ||
	value instanceof Date ||
	value instanceof Uint8Array ||
	["string", "number", "bigint", "boolean"].includes(typeof value);

/** Whether `value` is a date or a text of one, of a year the servers hold. */
function isDate(value: unknown): boolean {
	if (!(value instanceof Date) && typeof value !== "string") return false;
	const year = new Date(value).getUTCFullYear();
	return year >= 0 && year <= 9999;
}

const isNumber = (value: unknown): boolean =>
	typeof value === "bigint" || Number.isFinite(value);

const DECIMAL_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const TIME_TEXT = /^-?\d{1,3}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Whether `value` is of the kind of `column`. MySQL turns one into the other
 * (`'1abc' = 1`), and mysql2 writes an object or a list into the statement.
 */
function bindable(column: Column, value: unknown): boolean {
	// Drizzle binds it as the text of its JSON.
	if (column.dataType === "json") return true;
	if (!isScalar(value)) return false;
	const type = column.getSQLType();
	// Drizzle writes a date as its ISO text, which an invalid one has none of.
	if (column.dataType === "date") return isDate(value);
	if (TEXT_TYPE.test(type))
		return typeof value === "string" || value instanceof Date;
	if (/^(?:date|timestamp)/i.test(type)) return isDate(value);
	if (/^time/i.test(type))
		return typeof value === "string" && TIME_TEXT.test(value);
	if (column.dataType === "boolean" || /^bool/i.test(type))
		return typeof value === "boolean";
	const bytesOrText = typeof value === "string" || value instanceof Uint8Array;
	if (/^bit/i.test(type))
		return (
			typeof value === "boolean" ||
			isNumber(value) ||
			value instanceof Uint8Array
		);
	if (/^(?:dec|numeric|fixed|year)/i.test(type))
		return (
			isNumber(value) || (typeof value === "string" && DECIMAL_TEXT.test(value))
		);
	if (/^(?:(?:tiny|small|medium|big)?int|float|double|real|serial)/i.test(type))
		return isNumber(value);
	// A kind not known here takes what no server reads as a number.
	return bytesOrText;
}

/**
 * Whether a write may bind `value`: a column of your own is asked of what its
 * serialiser gives, and SQL made by the provider is what it is.
 */
function writable(column: Column, value: unknown): boolean {
	if (value === null || value === undefined || is(value, SQL)) return true;
	if (column.dataType !== "custom" && column.dataType !== "json")
		return bindable(column, value);
	let sent: unknown;
	try {
		sent = column.mapToDriverValue(value);
	} catch {
		return false;
	}
	if (is(sent, SQL)) return true;
	return column.dataType === "json" ? isScalar(sent) : bindable(column, sent);
}

/**
 * The characters MariaDB sorts whole: a sort key takes 4 bytes for each the
 * column may hold, and is cut at `max_sort_length`, 1024 bytes (the session
 * check refuses less).
 */
export const SORTED_WHOLE = 256;

/** Whether no value of `column` is longer than what MariaDB sorts. */
function sortsWhole(column: Column): boolean {
	const type = column.getSQLType();
	if (/^(?:(?:medium|long)?(?:text|blob)|blob|json)/i.test(type)) return false;
	const length = /^(?:var)?(?:char|binary)\((\d+)\)/i.exec(type)?.[1];
	return length === undefined || Number(length) <= SORTED_WHOLE;
}

/**
 * One language of the JSON of a localized column. `json_value` of MySQL gives
 * nothing for a text over 512 characters, so a text is read by `json_extract`,
 * where a JSON null is told apart first.
 */
function languageValue(
	column: unknown,
	language: string,
	kind: LanguageKind,
): SQL {
	const path = sql.raw(`'$."${language}"'`);
	if (kind === "number")
		return sql`cast(json_value(${column}, ${path}) as double)`;
	const held = sql`json_extract(${column}, ${path})`;
	if (kind === "boolean")
		return sql`(case json_unquote(${held}) when 'true' then 1 when 'false' then 0 end)`;
	return sql`((case when json_type(${held}) <> 'NULL' then json_unquote(${held}) end) collate utf8mb4_0900_bin)`;
}

/** The `date_format` of each period. */
const PERIODS = {
	hour: "%Y-%m-%dT%H:00:00",
	day: "%Y-%m-%d",
	week: "%Y-%m-%d",
	month: "%Y-%m",
	year: "%Y",
} as const;

/**
 * The second of a date and time kept as text, as RFC 3339 writes it: what it
 * says, less its offset. The session time zone has no part in it.
 */
function secondOfText(column: Column): SQL {
	const said = sql`cast(replace(left(${column}, 19), 'T', ' ') as datetime)`;
	const offset = sql`right(${column}, 6)`;
	const east = sql`(case when ${offset} regexp '^[+-][0-9]{2}:[0-9]{2}$' then (case when left(${offset}, 1) = '-' then -1 else 1 end) * (substr(${offset}, 2, 2) * 3600 + substr(${offset}, 5, 2) * 60) else 0 end)`;
	return sql`cast(timestampdiff(second, '1970-01-01', ${said}) - ${east} as signed)`;
}

/** Outside these, a float is not exact as a `decimal(65,30)`. */
const LEAST_FLOAT = "1e-13";
const MOST_FLOAT = "1e34";

/** The exact decimal type amounts and floats are added up as. */
const DECIMAL = "decimal(65,30)";

/*
 * No sum is made of floats, nor is any list of values gathered, which MariaDB
 * cuts without saying: each float is added up as the decimal it is written as.
 */
const sumOf: SqlDialect["sumOf"] = (
	name,
	value,
	{ integer },
	_addUp,
	refuse,
) => {
	// A decimal of 30 places is written with all of them: the zeros at the end
	// are cut, as the decimal of an integer has none.
	const exact = (sum: unknown) =>
		typeof sum === "string" && sum.includes(".")
			? sum.replace(/0+$/, "").replace(/\.$/, "")
			: (sum ?? null);
	if (integer)
		return {
			fields: { [name]: `cast(sum(${value}) as char)` },
			read: (row) => exact(row[name]),
		};
	const outside = `(${value} <> 0 and (abs(${value}) < ${LEAST_FLOAT} or abs(${value}) >= ${MOST_FLOAT}))`;
	return {
		fields: {
			[name]: `cast(sum(case when ${outside} then 0 else cast(cast(${value} as char) as ${DECIMAL}) end) as char)`,
			[`${name}o`]: `sum(${outside})`,
		},
		read: (row) =>
			Number(row[`${name}o`] ?? 0) > 0
				? refuse(
						`A sum on MySQL takes numbers from ${LEAST_FLOAT} to under ${MOST_FLOAT} in size, and zero: a value of this one is outside, so it would not be exact.`,
					)
				: exact(row[name]),
	};
};

const quote = (identifier: string): string =>
	`\`${identifier.replaceAll("`", "``")}\``;

export const mysqlDialect: SqlDialect = {
	name: "mysql",
	needsChecks: true,
	checksWrites: true,
	ownsTransactions: true,
	operationsRunAlone: true,
	quote,
	/*
	 * A backslash escapes in a literal, unless the session says otherwise: a
	 * text with one, or with a NUL, is written by its bytes. As an expression,
	 * in parentheses, both servers take it as a default: MariaDB takes no
	 * `_utf8mb4 X'…'` there.
	 */
	literal: (value) =>
		value.includes("\\") || value.includes("\0")
			? `(convert(X'${hexOf(value)}' using utf8mb4))`
			: `'${value.replaceAll("'", "''")}'`,
	booleanLiteral: (value) => String(value),
	bytesLiteral: (hex) => `X'${hex}'`,
	tableConfig: (table) =>
		getTableConfig(table as never) as unknown as TableConfig,
	// A unique constraint is an index like any other.
	uniqueConstraints: false,
	alterForeignKeys: true,
	// An enum is the type of its column.
	enumTypes: false,
	generatedMode: (declared) => declared ?? "virtual",
	orderOf: () => "",
	using: () => "",
	inlineIndexes: true,
	madeName: (name) => fittedNameOf(name, NAME_LENGTH),
	autoIncrement: "AUTO_INCREMENT",
	// A long text and JSON take a default as an expression only.
	defaultClause: (column, literal) =>
		/^(longtext|json)/.test(column.getSQLType()) ? `(${literal})` : literal,
	pendingColumn: (name, source, folded) =>
		tinyint(name).generatedAlwaysAs(
			() =>
				sql`case when ${sql.identifier(folded)} is null and ${sql.identifier(source)} is not null then 1 end`,
			{ mode: "virtual" },
		),
	hasSearch: false,
	indexesExpressions: false,
	textLengths: textLengthsOf,
	column(kind, name, shape) {
		switch (kind) {
			case "text":
				if (shape?.format === "date-time")
					return datetime(name, { mode: "date", fsp: 3 });
				if (shape?.format === "date") return binary(name, "varchar(10)");
				return binary(
					name,
					shape?.length === undefined ? "longtext" : `varchar(${shape.length})`,
				);
			case "integer":
				return bigint(name, { mode: "number" });
			case "real":
				return double(name);
			case "boolean":
				return boolean(name);
			case "json":
				return json(name);
		}
	},
	serialColumn: (name) =>
		bigint(name, { mode: "number" }).primaryKey().autoincrement(),
	table: (name, columns, extra) => mysqlTable(name, columns, extra as never),
	index: (name) => index(name),
	uniqueIndex: (name) => uniqueIndex(name),
	// InnoDB ends every index with the primary key.
	orderedIndex: (name, equal, order) =>
		index(name).on(
			...([...equal, ...(order === undefined ? [] : [order.value])] as [
				never,
				...never[],
			]),
		),
	searchStatements: () => [],
	searchIsIndex: false,
	searchIndexes: () => [],
	run: (exec, query) => exec.execute(query),
	selection: (column, _ddl, read) => readOf(column, read),
	collated,
	grouping: (column) => (needsCollation(column) ? collated(column) : undefined),
	sortsWhole,
	holdsDates: (column) => /^(?:datetime|timestamp)/i.test(column.getSQLType()),
	tie: (id) => sql`${id}`,
	plainIdOrder: true,
	holdsText: () => true,
	comparesText: isText,
	equalBytes: (column, value) => sql`${bytes(column)} = ${value}`,
	bytes,
	markLoose: (column) => {
		loose.add(column);
	},
	assertSession: readSession,
	comparedText: (column, operator, _value, stored, plain) =>
		isText(column)
			? sql`${collated(column)} ${sql.raw(operator)} ${sql.param(stored, column)}`
			: plain(),
	asText: (column) =>
		isText(column) ? sql`convert(${column} using utf8mb4)` : sql`${column}`,
	contains: (text, value) =>
		sql`instr(${text} collate utf8mb4_0900_bin, ${value}) > 0`,
	languageValue,
	boundBoolean: (value) => Number(value),
	rowLocks: true,
	// MySQL has one strength of `for update`.
	hold: (builder) => builder.for("update"),
	searchCatalog: later,
	returning: false,
	// MySQL puts a missing value first when ascending, and last when descending.
	placesNulls: false,
	bindable,
	writable,
	equalJson: (column, value, mariadb) => {
		const bound = sql.param(value, column);
		return mariadb
			? sql`json_equals(${column}, ${bound})`
			: sql`${column} = cast(${bound} as json)`;
	},
	// The name ends the message, after the value, which may hold anything.
	duplicateIndex: ({ code, message }) =>
		code === "ER_DUP_ENTRY"
			? (/ for key '(?:[^'.]*\.)?([^'.]+)'$/.exec(message)?.[1] ?? "")
			: undefined,
	searchNoun: "index",
	conflictOnIdOnly: false,
	abortsTransaction: false,
	amountPart(column, part) {
		const value = sql`json_value(${column}, ${sql.raw(`'$.${part}'`)})`;
		return part === "amount"
			? sql`cast(${value} as ${sql.raw(DECIMAL)})`
			: sql`${value} collate utf8mb4_0900_bin`;
	},
	grouped: collated,
	secondOf(column, dateOnly) {
		if (dateOnly)
			return sql`timestampdiff(second, '1970-01-01', cast(${column} as date))`;
		if (isText(column)) return secondOfText(column);
		return sql`floor(timestampdiff(microsecond, '1970-01-01', ${column}) / 1000000)`;
	},
	period(every, local) {
		const time = `date_add('1970-01-01', interval ${local} second)`;
		const day =
			every === "week"
				? `date_add(${time}, interval -weekday(${time}) day)`
				: time;
		return `date_format(${day}, '${PERIODS[every ?? "day"]}')`;
	},
	joined: (first, second) => `concat(${first}, ${second})`,
	sumOf,
	storedName: (name) => name,
	// Compared regardless of the case.
	foldName: (name) => name.toLowerCase(),
	dropsIndexesOfColumn: true,
	counterType: "bigint",
	counterKeyType: `varchar(${LONGEST}) ${BINARY}`,
	read: (db, query: SQL) => rowsOfQuery(db, query),
	currentSchema: sql`database()`,
	async existingColumns(db, table, schema) {
		const rows = await rowsOfQuery(
			db,
			sql`select column_name as name from information_schema.columns where table_schema = ${schemaNamed(schema)} and table_name = ${table}`,
		);
		return rows.map((row) => String(row.name));
	},
	// By the name as it is compared.
	async columnTypes(db, table, schema) {
		const rows = await rowsOfQuery(
			db,
			sql`select column_name as name, column_type as type from information_schema.columns where table_schema = ${schemaNamed(schema)} and table_name = ${table}`,
		);
		return new Map(
			rows.map((row) => [String(row.name).toLowerCase(), String(row.type)]),
		);
	},
	// By the name as it is compared.
	async textColumns(db, table, schema) {
		const rows = await rowsOfQuery(
			db,
			sql`select column_name as name, is_nullable as nullable from information_schema.columns where table_schema = ${schemaNamed(schema)} and table_name = ${table} and data_type in ('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext') and coalesce(generation_expression, '') = ''`,
		);
		return new Map(
			rows.map((row) => [
				String(row.name).toLowerCase(),
				row.nullable === "YES",
			]),
		);
	},
	async namesTaken(db) {
		const rows = await rowsOfQuery(
			db,
			sql`select table_name as name from information_schema.tables where table_schema = database() union select index_name as name from information_schema.statistics where table_schema = database() and index_name <> 'PRIMARY'`,
		);
		return rows.map((row) => String(row.name));
	},
	async existingIndexes(db, table, schema) {
		const rows = await rowsOfQuery(
			db,
			sql`select index_name as name, non_unique as shared, column_name as col, sub_part as part from information_schema.statistics where table_schema = ${schemaNamed(schema)} and table_name = ${table} order by index_name, seq_in_index`,
		);
		const indexes = new Map<
			string,
			TableIndex & { columns: (string | null)[]; partial: boolean }
		>();
		for (const row of rows) {
			const name = String(row.name);
			const index = indexes.get(name) ?? {
				name,
				unique: Number(row.shared) === 0,
				partial: false,
				columns: [],
				kind: name === "PRIMARY" ? "primary" : "index",
			};
			index.columns.push(row.col == null ? null : String(row.col));
			// Over the start of a column, it makes no key unique as declared.
			if (row.part != null) index.partial = true;
			indexes.set(name, index);
		}
		return [...indexes.values()];
	},
	// No search path: a name without a schema is of the current database.
	schemaElsewhere: async () => undefined,
	/*
	 * Each statement of DDL commits by itself, so there is no transaction to run
	 * them in: each leaves a state a later run goes on from.
	 */
	async applyDdl(db, statements, running) {
		for (const statement of statements) {
			running(statement);
			await db.execute(sql.raw(statement));
		}
		running(undefined);
	},
	transactionalDdl: false,
	addUniqueIndex: (name, table, columns) =>
		`CREATE UNIQUE INDEX ${name} ON ${table} (${columns});`,
	dropIndex: (name, table) => `DROP INDEX ${name} ON ${table};`,
	addedTextType: (column) => column.getSQLType(),
	// No index leaves rows out: the generated column it is over marks them.
	marksPending: ({ unique, columns }) =>
		!unique &&
		columns.length === 1 &&
		columns[0]?.toLowerCase().endsWith("_folded_pending") === true,
	pendingDefinition: (source, folded) =>
		`tinyint GENERATED ALWAYS AS (case when ${quote(folded)} is null and ${quote(source)} is not null then 1 end) VIRTUAL`,
	journal: {
		type: (key) => {
			if (key === "position") return "bigint";
			// The primary key, which no long text can be.
			return key === "entity" || key === "checksum"
				? `varchar(255) ${BINARY}`
				: `longtext ${BINARY}`;
		},
		/*
		 * No statement of MySQL reads the table it writes in its values, so the
		 * position is read first, under the lock of the migration.
		 */
		record: (db, table, columns, values) =>
			migrationLock(db, async (held) => {
				const [entity, checksum, plan, appliedAt] = columns.map((column) =>
					sql.raw(quote(column)),
				);
				const position = sql.raw(quote(columns[4] as string));
				const [row] = await rowsOfQuery(
					held,
					sql`select coalesce(max(${position}), 0) + 1 as next from ${sql.raw(table)} where ${entity} = ${values[0]}`,
				);
				const next = Number(row?.next ?? 1);
				await held.execute(
					sql`insert into ${sql.raw(table)} (${entity}, ${checksum}, ${plan}, ${appliedAt}, ${position}) values (${values[0]}, ${values[1]}, ${values[2]}, ${values[3]}, ${next}) on duplicate key update ${plan} = ${values[2]}, ${appliedAt} = ${values[3]}, ${position} = ${next}`,
				);
			}),
	},
	migrationLock,
	async existingForeignKeys(db, table) {
		const rows = await rowsOfQuery(
			db,
			sql`select constraint_name as name, column_name as col, referenced_table_name as target from information_schema.key_column_usage where table_schema = database() and table_name = ${table} and referenced_table_name is not null order by constraint_name, ordinal_position`,
		);
		const keys = new Map<string, { columns: string[]; target: string }>();
		for (const row of rows) {
			const name = String(row.name);
			const key = keys.get(name) ?? {
				columns: [],
				target: String(row.target),
			};
			key.columns.push(String(row.col));
			keys.set(name, key);
		}
		return [...keys.values()];
	},
	searchPrefix: (table) => `${table}_search_`,
	searchDigested: (_table, columns) => columns,
	searchObjects: (name) => [name],
	searchQuery: later,
	// It has no search.
	searchesOf: async () => ({ lacking: false, stale: [] }),
};
