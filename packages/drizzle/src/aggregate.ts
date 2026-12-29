import type {
	ProviderAggregate,
	ProviderAggregation,
	ProviderGroup,
	ProviderMeasure,
	ZoneOffset,
} from "@afora/core/adapters";
import { offsetTextOf } from "@afora/core/adapters";
import { type Column, type SQL, sql } from "drizzle-orm";
import type { AddUp, SqlDialect } from "./dialect";
import type { DrizzleTable } from "./provider";

/*
 * `aggregate` in one statement: the inner query reads what each group and each
 * value needs of the rows that match, the outer one adds it up. No sum is made
 * of floats, so each store gives the same.
 */

/** What the statement reads of the table. */
export interface AggregateSource {
	readonly table: DrizzleTable;
	readonly dialect: SqlDialect;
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

/** The value of a key, or a part of the amount it holds, as it is compared and counted. */
function heldIn(
	source: AggregateSource,
	{ key, part }: Pick<ProviderMeasure, "key" | "part">,
): SQL {
	const column = source.columnOf(key);
	const { dialect } = source;
	if (part !== undefined) {
		if (column.dataType !== "json")
			source.refuse(
				`The column of "${key}" is not a JSON one, which an amount with its currency is kept in.`,
			);
		return dialect.amountPart(column, part);
	}
	if (column.dataType === "json")
		source.refuse(
			`The column of "${key}" holds JSON, which is neither grouped nor added up.`,
		);
	return dialect.grouped(column, source.isText(key));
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
	dialect: SqlDialect,
	{ every, offsets = [] }: ProviderGroup,
	at: string,
	offset: string,
): SQL {
	const period = dialect.period(every, `(${at} + ${offset})`);
	if (every !== "hour") return sql.raw(period);
	const texts = [...new Set(offsets.map(({ seconds }) => seconds))]
		.map((seconds) => `WHEN ${seconds} THEN '${offsetTextOf(seconds)}'`)
		.join(" ");
	const zone = `CASE ${offset} ${texts} END`;
	return sql.raw(dialect.joined?.(period, zone) ?? `${period} || ${zone}`);
}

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
	const { dialect } = source;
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
		read(
			name,
			dialect.secondOf(source.columnOf(group.key), group.offsets === undefined),
		);
		const offset = group.offsets === undefined ? "0" : `o${at}`;
		if (group.offsets !== undefined)
			middle.push(`${offsetIn(name, group.offsets)} AS ${offset}`);
		fields[name] = periodIn(dialect, group, name, offset);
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
		const sum = dialect.sumOf(name, value, measure, addUp, source.refuse);
		for (const [key, text] of Object.entries(sum.fields)) field(key, text);
		return sum.read;
	});
	const quoted = (name: string) => sql.raw(dialect.quote(name));
	const matching = where === undefined ? sql`` : sql` WHERE ${where}`;
	// A select of nothing is no statement.
	const columns = inner.length === 0 ? sql`1 AS n` : sql.join(inner, sql`, `);
	const rows = sql`(SELECT ${columns} FROM ${source.table}${matching}) AS ${quoted("afora_rows")}`;
	return {
		fields,
		from:
			middle.length === 0
				? rows
				: sql`(SELECT ${quoted("afora_rows")}.*, ${sql.raw(middle.join(", "))} FROM ${rows}) AS ${quoted("afora_zoned")}`,
		groupBy: by.map((_, at) => sql.raw(String(at + 1))),
		rowOf: (row) => ({
			count: Number(row.total),
			by: by.map((_, at) => row[`g${at}`] ?? null),
			give: readers.map((of) => of(row) ?? null),
		}),
	};
}
