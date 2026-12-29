import { sql } from "drizzle-orm";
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
import type { TableConfig } from "../create-table";
import { readOf } from "../json-column";
import { vectorOf } from "../words";
import type { SqlDialect } from ".";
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
};
