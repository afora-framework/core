import { type Column, getTableName, inArray, type SQL, sql } from "drizzle-orm";
import {
	getTableConfig,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
	columnNameOf,
	type TableConfig,
	type TableIndex,
} from "../create-table";
import { searchOfTable } from "../scope-registry";
import {
	isSearchName,
	searchObjectsOf,
	searchStatementsOf,
	triggersOf,
} from "../words";
import { rowsOf, type SqlDialect } from ".";

/** The first and the second half of a sum of integers, that no number of rows overflows. */
const HALF = 4_294_967_296n;

/** The columns of the pragmas that are read. */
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
 * The rank of a row on SQLite, that of `rankOf` in core: more for each time the
 * `columns` hold one of `words`, less for a longer row. Every word has two
 * spaces on each side, so that two of the same side by side count twice.
 */
function rankOf(columns: readonly Column[], words: readonly string[]): SQL {
	const text = sql`(' ' || replace(${sql.join(
		columns.map((column) => sql`coalesce(nullif(${column}, '') || ' ', '')`),
		sql` || `,
	)}, ' ', '  '))`;
	const lost = (part: SQL) =>
		sql`(length(${text}) - length(replace(${text}, ${part}, '')))`;
	// Two spaces for each word, and the first.
	const total = sql`(${lost(sql`' '`)} / 200.0)`;
	return sql.join(
		words.map((word) => {
			const times = sql`(${lost(sql`${` ${word} `}`)} / ${sql.raw(`${Array.from(word).length + 2}.0`)})`;
			return sql`${times} / (${times} + 0.5 + ${total})`;
		}),
		sql` + `,
	);
}

export const sqliteDialect: SqlDialect = {
	name: "sqlite",
	quote: (identifier) => `"${identifier.replaceAll('"', '""')}"`,
	literal: (value) => `'${value.replaceAll("'", "''")}'`,
	booleanLiteral: (value) => (value ? "1" : "0"),
	bytesLiteral: (hex) => `X'${hex}'`,
	tableConfig: (table) =>
		getTableConfig(table as never) as unknown as TableConfig,
	uniqueConstraints: false,
	alterForeignKeys: false,
	enumTypes: false,
	generatedMode: (declared) => declared ?? "virtual",
	orderOf: () => "",
	using: () => "",
	inlineIndexes: false,
	madeName: (name) => name,
	autoIncrement: "AUTOINCREMENT",
	defaultClause: (_column, literal) => literal,
	hasSearch: true,
	indexesExpressions: true,
	column(kind, name) {
		switch (kind) {
			case "text":
				return text(name);
			case "integer":
				return integer(name);
			case "real":
				return real(name);
			case "boolean":
				return integer(name, { mode: "boolean" });
			case "json":
				return text(name, { mode: "json" });
		}
	},
	serialColumn: (name) => integer(name).primaryKey({ autoIncrement: true }),
	table: (name, columns, extra) => sqliteTable(name, columns, extra as never),
	index: (name) => index(name),
	uniqueIndex: (name) => uniqueIndex(name),
	orderedIndex: (name, equal, order) =>
		index(name).on(
			...([...equal, ...(order === undefined ? [] : [order.value])] as [
				never,
				...never[],
			]),
		),
	searchStatements: (table, columns, ddl) =>
		searchStatementsOf(table, columns, ddl),
	// It is no index of the table: `searchStatements` makes it.
	searchIsIndex: false,
	searchIndexes: () => [],
	run: (exec, query) => exec.run(query),
	/*
	 * Drizzle names the columns of a read of one table without it, and SQLite
	 * reads a quoted name no column has as a text: `"mood"` would give the value
	 * "mood" in every row. With its table, a column that is missing is an error,
	 * as on Postgres. It is written once, as every read uses it, and a `numeric`
	 * read as a `bigint` comes as text, as Drizzle reads it: the driver would
	 * round it.
	 */
	selection(column, ddl) {
		const name = `${sqliteDialect.quote(getTableName(column.table))}.${sqliteDialect.quote(columnNameOf(column, ddl))}`;
		return sql
			.raw(
				column.columnType === "SQLiteNumericBigInt"
					? `cast(${name} as text)`
					: name,
			)
			.mapWith(column);
	},
	collated: (column) => sql`${column}`,
	// The order the rows were inserted in.
	tie: () => sql`rowid`,
	plainIdOrder: false,
	holdsText: () => true,
	comparesText: () => true,
	// The binary collation, so that a `NOCASE` column compares exactly.
	equalBytes: (column, value) =>
		sql`${column} = ${sql.param(value, column)} COLLATE BINARY`,
	comparedText: (column, operator, _value, stored) =>
		sql`${column} ${sql.raw(operator)} ${sql.param(stored, column)} COLLATE BINARY`,
	asText: (column) => sql`${column}`,
	contains: (text, value) => sql`instr(${text}, ${value}) > 0`,
	languageValue: (column, language) =>
		sql`json_extract(${column}, ${sql.raw(`'$."${language}"'`)})`,
	boundBoolean: (value) => Number(value),
	// Its transactions run one at a time.
	rowLocks: false,
	hold: (builder) => builder,
	searchCatalog: (names) => ({
		from: sql`sqlite_master`,
		where: inArray(sql`name`, names),
	}),
	returning: true,
	placesNulls: true,
	searchNoun: "FTS5 table",
	conflictOnIdOnly: false,
	abortsTransaction: false,
	amountPart: (column, part) =>
		sql`json_extract(${column}, ${sql.raw(`'$.${part}'`)})`,
	grouped: (column) =>
		column.dataType === "string"
			? sql`${column} COLLATE BINARY`
			: sql`${column}`,
	secondOf(column) {
		if (column.dataType !== "date")
			return sql`CAST(strftime('%s', ${column}) AS integer)`;
		return (column as { readonly mode?: string }).mode === "timestamp_ms"
			? sql`(${column} - ((${column} % 1000) + 1000) % 1000) / 1000`
			: sql`${column}`;
	},
	period(every, local) {
		const format = (pattern: string, moved = "") =>
			`strftime('${pattern}', ${local}, 'unixepoch'${moved})`;
		switch (every) {
			case "hour":
				return format("%Y-%m-%dT%H:00:00");
			case "week":
				return format("%Y-%m-%d", ", 'weekday 0', '-6 days'");
			case "month":
				return format("%Y-%m");
			case "year":
				return format("%Y");
			default:
				return format("%Y-%m-%d");
		}
	},
	// SQLite has no decimals: integers in two halves, floats added here.
	sumOf(name, value, { integer: whole }, addUp) {
		if (whole)
			return {
				fields: {
					[`${name}h`]: `CAST(sum(${value} >> 32) AS text)`,
					[`${name}l`]: `CAST(sum(${value} & 4294967295) AS text)`,
				},
				read(row) {
					const [high, low] = [row[`${name}h`], row[`${name}l`]] as string[];
					return high === null || high === undefined
						? null
						: String(BigInt(high) * HALF + BigInt(low as string));
				},
			};
		return {
			fields: {
				[name]: `group_concat(CASE WHEN ${value} IS NOT NULL THEN printf('%!.17g', ${value}) END)`,
			},
			read: (row) =>
				typeof row[name] === "string"
					? addUp((row[name] as string).split(",").map(Number))
					: null,
		};
	},
	transactionalDdl: true,
	addUniqueIndex: (name, table, columns) =>
		`CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${table} (${columns});`,
	dropIndex: (name) => `DROP INDEX IF EXISTS ${name};`,
	addedTextType: () => "text",
	marksPending: ({ partial, unique, columns: [first, ...others] }) =>
		partial && !unique && first === "id" && others.length === 0,
	storedName: (name) => name,
	// Regardless of the case.
	foldName: (name) => name.toLowerCase(),
	dropsIndexesOfColumn: false,
	counterKeyType: "text",
	counterType: "integer",
	read: (db, query) => db.all(query),
	currentSchema: undefined,
	async existingColumns(db, table) {
		// `table_info` leaves out the generated columns, which `hidden` has as 2
		// and 3; 1 is a hidden column of a virtual table.
		const result = await db.all(
			sql.raw(`PRAGMA table_xinfo(${sqliteDialect.quote(table)})`),
		);
		return rowsOf(result, TABLE_XINFO)
			.filter((row) => Number(row.hidden) !== 1)
			.map((row) => String(row.name));
	},
	async textColumns(db, table) {
		const result = await db.all(
			sql.raw(`PRAGMA table_xinfo(${sqliteDialect.quote(table)})`),
		);
		return new Map(
			rowsOf(result, TABLE_XINFO)
				.filter(
					(row) =>
						Number(row.hidden) === 0 &&
						/char|clob|text/i.test(String(row.type)),
				)
				.map((row) => [
					sqliteDialect.foldName(String(row.name)),
					Number(row.notnull) === 0,
				]),
		);
	},
	async namesTaken(db) {
		const found = await db.all(sql`SELECT name FROM sqlite_master`);
		return rowsOf(found, ["name"]).map((row) => String(row.name));
	},
	async existingIndexes(db, table) {
		const { quote } = sqliteDialect;
		const rows = async (query: string, names: readonly string[]) =>
			rowsOf(await db.all(sql.raw(query)), names);
		const indexes: TableIndex[] = [];
		for (const row of await rows(
			`PRAGMA index_list(${quote(table)})`,
			INDEX_LIST,
		)) {
			const name = String(row.name);
			const columns = await rows(
				`PRAGMA index_info(${quote(name)})`,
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
	},
	// It has one schema.
	schemaElsewhere: async () => undefined,
	async applyDdl(db, statements, running) {
		if (db.resultKind !== "sync") {
			// biome-ignore lint/suspicious/noExplicitAny: dialect specific transaction
			await db.transaction(async (tx: any) => {
				for (const statement of statements) {
					running(statement);
					await tx.run(sql.raw(statement));
				}
				running(undefined);
			});
			return;
		}
		db.run(sql`BEGIN`);
		try {
			for (const statement of statements) {
				running(statement);
				db.run(sql.raw(statement));
			}
			running(undefined);
			db.run(sql`COMMIT`);
		} catch (error) {
			db.run(sql`ROLLBACK`);
			throw error;
		}
	},
	searchPrefix: (table) => `${table}_search_`,
	searchDigested: (_table, columns) => columns,
	searchObjects: (name) => [
		name,
		`${name}_ids`,
		...triggersOf(name).map((trigger) => trigger.name),
	],
	searchQuery(search, id, columns, asked) {
		const [found, ids] = [
			sql.identifier(search.name),
			sql.identifier(`${search.name}_ids`),
		];
		// Each word is a string of FTS5, which holds letters and digits alone.
		const words = asked.map((word) => `"${word}"`).join(" ");
		return {
			matching: sql`${id} IN (SELECT i."id" FROM ${found} f JOIN ${ids} i ON i."n" = f.rowid WHERE f.${found} MATCH ${words})`,
			order: sql`${rankOf(columns, asked)} DESC`,
		};
	},
	async searchesOf(db, table, _indexes, declared) {
		const name = getTableName(table);
		const wanted = searchOfTable.get(table)?.name;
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
				return isSearchName(search, name, sqliteDialect) &&
					String(trigger.sql).includes(
						`DELETE FROM ${sqliteDialect.quote(search)} WHERE rowid = (SELECT "n" FROM ${sqliteDialect.quote(`${search}_ids`)}`,
					)
					? [search]
					: [];
			}),
		);
		const objects = searchObjectsOf(table, sqliteDialect);
		const there = new Set(
			objects.length === 0 ? [] : await sqliteDialect.namesTaken(db),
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
	},
};
