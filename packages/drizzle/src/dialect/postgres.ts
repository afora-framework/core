import { getTableName, type SQL, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	doublePrecision,
	getTableConfig,
	index,
	jsonb,
	pgTable,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import type { TableConfig, TableIndex } from "../create-table";
import { readOf } from "../json-column";
import { headOf, POSTGRES_BYTES } from "../names";
import { isSearchName } from "../words";
import { rowsOf, type SqlDialect } from ".";
import { sqliteDialect } from "./sqlite";

/** Whether a column is text, which `COLLATE "C"` applies to. */
const isPgText = (column: unknown): boolean =>
	/^Pg(Text|Varchar|Char)/.test((column as { columnType: string }).columnType);

/**
 * The tail of an index that serves an `orderBy` as the provider asks for it
 * (`orderOf` in provider.ts): the key ascending with missing values first
 * (read backwards it is descending with them last), then the id. Text is
 * bytewise, `COLLATE "C"`, as in the query; other types carry no collation. A
 * collated key is an expression, whose order drizzle-kit writes as it is
 * given. The id is never missing, so it is ordered without saying where
 * missing values go, in the query too.
 */
function orderedColumns(key: unknown, id: unknown): unknown[] {
	const last = isPgText(id)
		? (id as { op(value: string): unknown }).op('COLLATE "C"')
		: id;
	// The key can be the id itself (the same column object): once is enough.
	if (key === id) return [last];
	const ordered = (column: unknown) =>
		(column as { asc(): { nullsFirst(): unknown } }).asc().nullsFirst();
	// `.op()` writes the collation as the operator class of the column, which
	// drizzle-kit reads back as the same index; a `sql` expression would read
	// back as a plain column, and `push` would drop and recreate it on each run.
	const head = isPgText(key)
		? (ordered(key) as { op(value: string): unknown }).op(
				'COLLATE "C" ASC NULLS FIRST',
			)
		: ordered(key);
	return [head, last];
}

/** The configuration of Postgres for a language, one of the list `repositoryOf` takes. */
const configurationOf = (language = "simple"): SQL => {
	if (!/^[a-z]+$/.test(language)) throw new TypeError(`Bad language.`);
	return sql.raw(`'${language}'::regconfig`);
};

/** The `tsvector` of the columns of words, as the index and the query write it. */
function vectorOf(columns: readonly unknown[], language?: string): SQL {
	const texts = columns.map((column) => sql`coalesce(${column}, '')`);
	return sql`to_tsvector(${configurationOf(language)}, ${sql.join(texts, sql` || ' ' || `)})`;
}

export const postgresDialect: SqlDialect = {
	name: "postgres",
	quote: (identifier) => sqliteDialect.quote(identifier),
	literal: (value) => sqliteDialect.literal(value),
	booleanLiteral: (value) => String(value),
	bytesLiteral: (hex) => `'\\x${hex}'`,
	tableConfig: (table) =>
		getTableConfig(table as never) as unknown as TableConfig,
	uniqueConstraints: true,
	alterForeignKeys: true,
	enumTypes: true,
	generatedMode: () => "stored",
	/*
	 * The operator class of an index of `drizzleTableOf` holds its collation and
	 * its whole order (`COLLATE "C" ASC NULLS FIRST`), which is not written
	 * twice.
	 */
	orderOf(key) {
		const { order = "asc", nulls, opClass } = key.indexConfig ?? {};
		const operator = opClass === undefined ? "" : ` ${opClass}`;
		if (/\s(ASC|DESC|NULLS (FIRST|LAST))$/i.test(operator)) return operator;
		const direction = order === "desc" ? " DESC" : "";
		// What Postgres does without it: last ascending, first descending.
		const usual = order === "desc" ? "first" : "last";
		return nulls === undefined || nulls === usual
			? `${operator}${direction}`
			: `${operator}${direction} NULLS ${nulls.toUpperCase()}`;
	},
	using: (method) => ` USING ${method ?? "btree"}`,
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
				return bigint(name, { mode: "number" });
			case "real":
				return doublePrecision(name);
			case "boolean":
				return boolean(name);
			case "json":
				return jsonb(name);
		}
	},
	serialColumn: (name) =>
		bigint(name, { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	table: (name, columns, extra) => pgTable(name, columns, extra as never),
	index: (name) => index(name),
	uniqueIndex: (name) => uniqueIndex(name),
	// The order the provider asks for, so that the index serves it.
	orderedIndex(name, equal, order) {
		const tail =
			order === undefined
				? []
				: order.expression
					? [
							sql`${order.value} ASC NULLS FIRST`,
							// The id alone, as `orderedColumns` writes it for a key that is it.
							...orderedColumns(order.id, order.id),
						]
					: orderedColumns(order.value, order.id);
		return index(name).on(...([...equal, ...tail] as [never, ...never[]]));
	},
	searchStatements: () => [],
	searchIsIndex: true,
	searchIndexes: (name, columns, language) =>
		columns.length === 0
			? []
			: [index(name).using("gin", vectorOf(columns, language) as never)],
	run: (exec, query) => exec.execute(query),
	selection: (column, _ddl, json) => readOf(column, json),
	// The default collation is the database's.
	collated: (column) =>
		isPgText(column) ? sql`${column} COLLATE "C"` : sql`${column}`,
	// No stable physical order: by id, which is insertion order for UUID v7 ids.
	tie: (id) => postgresDialect.collated(id),
	// Postgres takes `NULLS FIRST` for another order than that of an index
	// (`orderedColumns`, or the primary key), and sorts.
	plainIdOrder: true,
	// No text of Postgres has a NUL.
	holdsText: (text) => !text.includes("\0"),
	// A JSON column is compared as JSON.
	comparesText: (column) => column.dataType !== "json",
	// Text in the collation "C", so `citext` and a nondeterministic collation
	// compare exactly.
	equalBytes: (column, value) =>
		sql`CAST(${column} AS text) COLLATE "C" = ${value}`,
	comparedText: (column, operator, value, _stored, plain) =>
		isPgText(column)
			? plain()
			: sql`CAST(${column} AS text) COLLATE "C" ${sql.raw(operator)} ${value}`,
	asText: (column) => sql`CAST(${column} AS text) COLLATE "C"`,
	contains: (text, value) => sql`strpos(${text}, ${value}) > 0`,
	/*
	 * The JSON is read through its text, which also reads what Bun SQL stores,
	 * a JSON string holding the JSON; a text is compared by code point.
	 */
	languageValue(column, language, kind) {
		const text = sql`((${column} #>> '{}')::jsonb ->> ${sql.raw(`'${language}'`)})`;
		if (kind === "number") return sql`(${text}::double precision)`;
		if (kind === "boolean") return sql`(${text}::boolean)`;
		return sql`(${text} COLLATE "C")`;
	},
	boundBoolean: (value) => value,
	rowLocks: true,
	hold: (builder, strength) => builder.for(strength),
	searchCatalog: (names) => ({
		from: sql`pg_class`,
		where: sql`oid = to_regclass(${postgresDialect.quote(names[0] as string)}::text)`,
	}),
	returning: true,
	placesNulls: true,
	searchNoun: "index",
	// `ON CONFLICT (id)` does not cover the other unique indexes.
	conflictOnIdOnly: true,
	abortsTransaction: true,
	amountPart(column, part) {
		// Some drivers keep a JSON string that holds the JSON (see `jsonReaderOf`).
		const json = sql`CAST(${column} AS jsonb)`;
		const value = sql`(CASE jsonb_typeof(${json}) WHEN 'string' THEN CAST(${json} #>> '{}' AS jsonb) ELSE ${json} END ->> ${sql.raw(`'${part}'`)})`;
		return part === "amount"
			? sql`CAST(${value} AS numeric)`
			: sql`${value} COLLATE "C"`;
	},
	grouped(column, isText) {
		if (isPgText(column)) return sql`${column} COLLATE "C"`;
		// A uuid or a citext is compared as its text.
		return isText ? sql`CAST(${column} AS text) COLLATE "C"` : sql`${column}`;
	},
	secondOf(column, dateOnly) {
		if (dateOnly)
			return sql`CAST(extract(epoch FROM CAST(CAST(${column} AS date) AS timestamp)) AS bigint)`;
		const time = isPgText(column)
			? sql`CAST(${column} AS timestamptz)`
			: sql`${column}`;
		return sql`CAST(floor(extract(epoch FROM ${time})) AS bigint)`;
	},
	period(every, local) {
		const time = `to_timestamp(${local}) AT TIME ZONE 'UTC'`;
		const format = (pattern: string, value = time) =>
			`to_char(${value}, '${pattern}')`;
		switch (every) {
			case "hour":
				return format('YYYY-MM-DD"T"HH24:00:00');
			case "week":
				return format("YYYY-MM-DD", `date_trunc('week', ${time})`);
			case "month":
				return format("YYYY-MM");
			case "year":
				return format("YYYY");
			default:
				return format("YYYY-MM-DD");
		}
	},
	sumOf(name, value, { integer }, addUp) {
		const plain = (row: Readonly<Record<string, unknown>>) => row[name];
		if (integer)
			return {
				fields: { [name]: `CAST(sum(CAST(${value} AS numeric)) AS text)` },
				read: plain,
			};
		// By its text, a float is the decimal it is written as. Past 2^53 Postgres
		// may write one more digit than JavaScript does: those are read, and added here.
		const large = `abs(${value}) >= 9007199254740992`;
		return {
			fields: {
				[name]: `CAST(sum(CASE WHEN ${large} THEN 0 ELSE CAST(CAST(${value} AS text) AS numeric) END) AS text)`,
				[`${name}l`]: `string_agg(CASE WHEN ${large} THEN CAST(${value} AS text) END, ',')`,
			},
			read(row) {
				const [sum, others] = [row[name], row[`${name}l`]];
				return typeof sum === "string" && typeof others === "string"
					? addUp([sum, ...others.split(",").map(Number)])
					: sum;
			},
		};
	},
	transactionalDdl: true,
	addUniqueIndex: (name, table, columns) =>
		sqliteDialect.addUniqueIndex(name, table, columns),
	dropIndex: (name, table) => sqliteDialect.dropIndex(name, table),
	addedTextType: (column) => sqliteDialect.addedTextType(column),
	marksPending: (index) => sqliteDialect.marksPending(index),
	storedName: (name) => headOf(name, POSTGRES_BYTES),
	foldName: (name) => postgresDialect.storedName(name),
	dropsIndexesOfColumn: true,
	counterKeyType: "text",
	counterType: "bigint",
	read: (db, query) => db.execute(query),
	currentSchema: sql`current_schema()`,
	async existingColumns(db, table, schema) {
		const result = await db.execute(
			sql`SELECT column_name FROM information_schema.columns WHERE table_schema = ${schema ?? sql`current_schema()`} AND table_name = ${postgresDialect.storedName(table)}`,
		);
		return rowsOf(result, ["column_name"]).map((row) =>
			String(row.column_name),
		);
	},
	async textColumns(db, table, schema) {
		const names = ["column_name", "is_nullable"];
		const result = await db.execute(
			sql`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = ${schema ?? sql`current_schema()`} AND table_name = ${postgresDialect.storedName(table)} AND data_type IN ('text', 'character varying') AND is_generated = 'NEVER'`,
		);
		return new Map(
			rowsOf(result, names).map((row) => [
				String(row.column_name),
				row.is_nullable === "YES",
			]),
		);
	},
	async namesTaken(db) {
		const found = await db.execute(
			sql`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema()`,
		);
		return rowsOf(found, ["name"]).map((row) => String(row.name));
	},
	async existingIndexes(db, table, schema) {
		// One row per column: the drivers agree on text, and not on arrays.
		const found = rowsOf(
			await db.execute(
				sql`SELECT i.relname AS name, x.indisunique AND x.indisvalid AS "isUnique", x.indpred IS NOT NULL AS "isPartial", COALESCE(o.contype::text, '') AS type, a.attname AS "column" FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace LEFT JOIN pg_constraint o ON o.conindid = x.indexrelid AND o.contype IN ('p', 'u') CROSS JOIN LATERAL unnest(x.indkey::int2[]) WITH ORDINALITY AS k(number, position) LEFT JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.number AND k.number > 0 WHERE n.nspname = ${schema ?? sql`current_schema()`} AND t.relname = ${postgresDialect.storedName(table)} AND k.position <= x.indnkeyatts ORDER BY i.relname, k.position`,
			),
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
	},
	// Through the `search_path`.
	async schemaElsewhere(db, name) {
		const [found] = rowsOf(
			await db.execute(
				sql`SELECT n.nspname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(${postgresDialect.quote(name)}) AND n.nspname IS DISTINCT FROM current_schema()`,
			),
			["name"],
		);
		return found === undefined ? undefined : String(found.name);
	},
	async applyDdl(db, statements, running) {
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific transaction
		await db.transaction(async (tx: any) => {
			for (const statement of statements) {
				running(statement);
				await tx.execute(sql.raw(statement));
			}
			running(undefined);
		});
	},
	// It keeps 63 bytes of a name, so the digest is of the table too.
	searchPrefix: (table) => `${headOf(table, 47)}_search_`,
	searchDigested: (table, columns, language) => [
		table,
		columns,
		language ?? "simple",
	],
	searchObjects: (name) => [name],
	searchQuery(search, _id, columns, asked) {
		const vector = vectorOf(columns, search.language);
		const words = sql`plainto_tsquery(${configurationOf(search.language)}, ${asked.join(" ")})`;
		return {
			matching: sql`${vector} @@ ${words}`,
			// 1: a longer text counts less.
			order: sql`ts_rank(${vector}, ${words}, 1) DESC`,
		};
	},
	async searchesOf(db, table, indexes, declared) {
		const name = getTableName(table);
		const named = indexes.filter(
			(index) =>
				!declared.has(index) && isSearchName(index, name, postgresDialect),
		);
		if (named.length === 0) return { lacking: false, stale: [] };
		const made = new Set(
			rowsOf(
				await db.execute(
					sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = ${postgresDialect.storedName(name)}`,
				),
				["indexname", "indexdef"],
			)
				.filter(({ indexdef }) =>
					/ USING gin \(to_tsvector\(.*COALESCE\(/is.test(String(indexdef)),
				)
				.map(({ indexname }) => String(indexname)),
		);
		return { lacking: false, stale: named.filter((index) => made.has(index)) };
	},
};
