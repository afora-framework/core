import type {
	ProviderAggregate,
	ProviderAggregation,
	ProviderGroup,
	ProviderMeasure,
	ZoneOffset,
} from "@afora/core/adapters";
import { offsetTextOf } from "@afora/core/adapters";
import { type Column, type SQL, sql } from "drizzle-orm";
import type { DrizzleTable } from "./provider";

/*
 * `aggregate` in one statement: the inner query reads what each group and each
 * value needs of the rows that match, the outer one adds it up. No sum is made
 * of floats, so each store gives the same.
 */

/** What the statement reads of the table. */
export interface AggregateSource {
	readonly table: DrizzleTable;
	readonly postgres: boolean;
	/** The column of a key. */
	readonly columnOf: (key: string) => Column;
	/** Whether a key holds texts, which are told apart byte by byte. */
	readonly isText: (key: string) => boolean;
	readonly refuse: (reason: string) => never;
}

/** The fields a statement selects, in order, and how to read its rows. */
export interface AggregateStatement {
	readonly fields: Record<string, SQL>;
	readonly from: SQL;
	/** What it groups by: the positions of the first fields. */
	readonly groupBy: readonly SQL[];
	rowOf(row: Readonly<Record<string, unknown>>): ProviderAggregate;
}

const isPgText = (column: Column): boolean =>
	/^Pg(Text|Varchar|Char)/.test(column.columnType);

/** The value of a key, or a part of the amount it holds, as it is compared and counted. */
function heldIn(
	source: AggregateSource,
	{ key, part }: Pick<ProviderMeasure, "key" | "part">,
): SQL {
	const column = source.columnOf(key);
	const { postgres } = source;
	if (part !== undefined) {
		if (column.dataType !== "json")
			source.refuse(
				`The column of "${key}" is not a JSON one, which an amount with its currency is kept in.`,
			);
		if (!postgres)
			return sql`json_extract(${column}, ${sql.raw(`'$.${part}'`)})`;
		// Some drivers keep a JSON string that holds the JSON (see `jsonReaderOf`).
		const json = sql`CAST(${column} AS jsonb)`;
		const value = sql`(CASE jsonb_typeof(${json}) WHEN 'string' THEN CAST(${json} #>> '{}' AS jsonb) ELSE ${json} END ->> ${sql.raw(`'${part}'`)})`;
		return part === "amount"
			? sql`CAST(${value} AS numeric)`
			: sql`${value} COLLATE "C"`;
	}
	if (column.dataType === "json")
		source.refuse(
			`The column of "${key}" holds JSON, which is neither grouped nor added up.`,
		);
	if (!postgres)
		return column.dataType === "string"
			? sql`${column} COLLATE BINARY`
			: sql`${column}`;
	if (isPgText(column)) return sql`${column} COLLATE "C"`;
	// A uuid or a citext is compared as its text.
	return source.isText(key)
		? sql`CAST(${column} AS text) COLLATE "C"`
		: sql`${column}`;
}

/** The second (since 1970) of the date, or date and time, of a key. */
function secondOf(source: AggregateSource, { key, offsets }: ProviderGroup) {
	const column = source.columnOf(key);
	if (source.postgres) {
		if (offsets === undefined)
			return sql`CAST(extract(epoch FROM CAST(CAST(${column} AS date) AS timestamp)) AS bigint)`;
		const time = isPgText(column)
			? sql`CAST(${column} AS timestamptz)`
			: sql`${column}`;
		return sql`CAST(floor(extract(epoch FROM ${time})) AS bigint)`;
	}
	if (column.dataType !== "date")
		return sql`CAST(strftime('%s', ${column}) AS integer)`;
	return (column as { readonly mode?: string }).mode === "timestamp_ms"
		? sql`(${column} - ((${column} % 1000) + 1000) % 1000) / 1000`
		: sql`${column}`;
}

/** The offset at the second `at`, found by halves: a zone has some hundreds of them. */
function offsetIn(at: string, offsets: readonly ZoneOffset[]): string {
	const [first] = offsets;
	if (offsets.length < 2) return String(first?.seconds ?? 0);
	const middle = offsets.length >> 1;
	const { from } = offsets[middle] as ZoneOffset;
	return `CASE WHEN ${at} < ${from} THEN ${offsetIn(at, offsets.slice(0, middle))} ELSE ${offsetIn(at, offsets.slice(middle))} END`;
}

/** The period that holds the second `at` of its zone, as `periodOf` writes it. */
function periodIn(
	postgres: boolean,
	{ every, offsets = [] }: ProviderGroup,
	at: string,
	offset: string,
): SQL {
	const local = `(${at} + ${offset})`;
	const format = (pg: string, lite: string, moved = "") =>
		postgres
			? `to_char(${moved || `to_timestamp(${local}) AT TIME ZONE 'UTC'`}, '${pg}')`
			: `strftime('${lite}', ${local}, 'unixepoch'${moved})`;
	switch (every) {
		case "hour": {
			const texts = [...new Set(offsets.map(({ seconds }) => seconds))]
				.map((seconds) => `WHEN ${seconds} THEN '${offsetTextOf(seconds)}'`)
				.join(" ");
			return sql.raw(
				`${format('YYYY-MM-DD"T"HH24:00:00', "%Y-%m-%dT%H:00:00")} || CASE ${offset} ${texts} END`,
			);
		}
		case "week":
			return sql.raw(
				format(
					"YYYY-MM-DD",
					"%Y-%m-%d",
					postgres
						? `date_trunc('week', to_timestamp(${local}) AT TIME ZONE 'UTC')`
						: ", 'weekday 0', '-6 days'",
				),
			);
		case "month":
			return sql.raw(format("YYYY-MM", "%Y-%m"));
		case "year":
			return sql.raw(format("YYYY", "%Y"));
		default:
			return sql.raw(format("YYYY-MM-DD", "%Y-%m-%d"));
	}
}

/** The first and the second half of a sum of integers, that no number of rows overflows. */
const HALF = 4_294_967_296n;

/** The exact sum of `list`, numbers or the text of decimals, as the text of a decimal. */
type AddUp = (list: readonly (number | string)[]) => string;

/**
 * The statement of `aggregation` over the rows that match `where`. `addUp`
 * gives the exact sum of numbers, for SQLite, which has no decimals.
 */
export function aggregateStatementOf(
	source: AggregateSource,
	{ by, give }: ProviderAggregation,
	where: SQL | undefined,
	addUp: AddUp,
): AggregateStatement {
	const { postgres } = source;
	const inner: SQL[] = [];
	const middle: string[] = [];
	const fields: Record<string, SQL> = {};
	const read = (name: string, value: SQL) => {
		inner.push(sql`${value} AS ${sql.raw(name)}`);
		return name;
	};
	for (const [at, group] of by.entries()) {
		const name = `g${at}`;
		if (group.every === undefined) {
			const field = sql.raw(read(name, heldIn(source, group)));
			// Read as a row is: a boolean of SQLite is a number.
			fields[name] =
				group.part === undefined
					? field.mapWith(source.columnOf(group.key))
					: field;
			continue;
		}
		read(name, secondOf(source, group));
		const offset = group.offsets === undefined ? "0" : `o${at}`;
		if (group.offsets !== undefined)
			middle.push(`${offsetIn(name, group.offsets)} AS ${offset}`);
		fields[name] = periodIn(postgres, group, name, offset);
	}
	fields.total = sql`count(*)`;
	const readers = give.map((measure, at) => {
		const name = `v${at}`;
		const value = read(name, heldIn(source, measure));
		const field = (key: string, text: string) => {
			fields[key] = sql.raw(text);
		};
		const plain = (row: Readonly<Record<string, unknown>>) => row[name];
		switch (measure.give) {
			case "count":
				field(name, `count(${value})`);
				return plain;
			case "distinct":
				field(name, `count(DISTINCT ${value})`);
				return plain;
			case "min":
			case "max": {
				const best = sql.raw(`${measure.give}(${value})`);
				fields[name] =
					measure.part === undefined
						? best.mapWith(source.columnOf(measure.key))
						: best;
				return plain;
			}
			default:
				break;
		}
		if (postgres) {
			if (measure.integer) {
				field(name, `CAST(sum(CAST(${value} AS numeric)) AS text)`);
				return plain;
			}
			// By its text, a float is the decimal it is written as. Past 2^53 Postgres
			// may write one more digit than JavaScript does: those are read, and added here.
			const large = `abs(${value}) >= 9007199254740992`;
			field(
				name,
				`CAST(sum(CASE WHEN ${large} THEN 0 ELSE CAST(CAST(${value} AS text) AS numeric) END) AS text)`,
			);
			field(
				`${name}l`,
				`string_agg(CASE WHEN ${large} THEN CAST(${value} AS text) END, ',')`,
			);
			return (row: Readonly<Record<string, unknown>>) => {
				const [sum, others] = [row[name], row[`${name}l`]];
				return typeof sum === "string" && typeof others === "string"
					? addUp([sum, ...others.split(",").map(Number)])
					: sum;
			};
		}
		if (measure.integer) {
			field(`${name}h`, `CAST(sum(${value} >> 32) AS text)`);
			field(`${name}l`, `CAST(sum(${value} & 4294967295) AS text)`);
			return (row: Readonly<Record<string, unknown>>) => {
				const [high, low] = [row[`${name}h`], row[`${name}l`]] as string[];
				return high === null || high === undefined
					? null
					: String(BigInt(high) * HALF + BigInt(low as string));
			};
		}
		field(
			name,
			`group_concat(CASE WHEN ${value} IS NOT NULL THEN printf('%!.17g', ${value}) END)`,
		);
		return (row: Readonly<Record<string, unknown>>) =>
			typeof row[name] === "string"
				? addUp((row[name] as string).split(",").map(Number))
				: null;
	});
	const matching = where === undefined ? sql`` : sql` WHERE ${where}`;
	// A select of nothing is no statement.
	const columns = inner.length === 0 ? sql`1 AS n` : sql.join(inner, sql`, `);
	const rows = sql`(SELECT ${columns} FROM ${source.table}${matching}) AS "afora_rows"`;
	return {
		fields,
		from:
			middle.length === 0
				? rows
				: sql`(SELECT "afora_rows".*, ${sql.raw(middle.join(", "))} FROM ${rows}) AS "afora_zoned"`,
		groupBy: by.map((_, at) => sql.raw(String(at + 1))),
		rowOf: (row) => ({
			count: Number(row.total),
			by: by.map((_, at) => row[`g${at}`] ?? null),
			give: readers.map((of) => of(row) ?? null),
		}),
	};
}
