import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "@afora/core";
import {
	foldText,
	orderKindOf,
	type RepositoryContext,
	type RepositoryData,
	searchWordsOf,
} from "@afora/core/adapters";
import {
	and,
	type Column,
	getTableColumns,
	getTableName,
	isNotNull,
	isNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { columnNameOf, type DdlDialect, schemaOf } from "./create-table";
import { madeColumnsOf, snakeCaseOf } from "./migrate";
import { inOneTransaction } from "./mysql-connection";
import type { DrizzleTable, Mapping } from "./provider";
import { searchOfTable, textOfTable } from "./scope-registry";
import { wordsNameOf } from "./words";

/** The column that keeps the folded text of a key. */
interface FoldedColumn {
	readonly column: Column;
	/** Its key in the Drizzle table. */
	readonly property: string;
}

/** The folded columns of a table, by the data key whose text they keep. */
export type FoldedColumns = Readonly<Record<string, FoldedColumn>>;

/** A column the provider writes by the value of a key: its folded text, or its words. */
export interface KeptColumn extends FoldedColumn {
	/** The data key whose value it is made from. */
	readonly key: string;
	/** What it is called in a message. */
	readonly what: "folded text" | "text to search";
	/** What it holds for a value of the key; `null` for a missing one. */
	of(value: unknown): string | null;
}

/** The columns a table keeps beside its values: those of `folded`, and those of the words of its search. */
export function keptColumnsOf(
	table: object,
	declared: Readonly<Record<string, Column>>,
	folded: FoldedColumns,
): KeptColumn[] {
	const kept: KeptColumn[] = Object.entries(folded).map(([key, column]) => ({
		...column,
		key,
		what: "folded text" as const,
		of: foldedOf,
	}));
	const words = searchOfTable.get(table)?.columns ?? new Map<string, string>();
	for (const [key, property] of words) {
		const column = declared[property];
		if (column === undefined) continue;
		kept.push({
			key,
			property,
			column,
			what: "text to search",
			of: (value) =>
				typeof value === "string" ? searchWordsOf(value, words.size) : null,
		});
	}
	return kept;
}

/** The SQL name of the column with the folded text of the column `name`. */
export const foldedNameOf = (name: string): string => `${name}_folded`;

/** What the folded column holds for a value of its key. */
const foldedOf = (value: unknown): string | null =>
	typeof value === "string" ? foldText(value) : null;

const wrongText = (reason: string): never => {
	throw new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: { reason },
	});
};

/** The keys whose folded text each table written by hand keeps, from the option `text`. */
export type DeclaredText = ReadonlyMap<object, ReadonlySet<string>>;

/** The option `text` of the provider, checked against its `tables`, by table. */
export function declaredTextOf(
	text: unknown,
	tables: Readonly<Record<string, object>>,
): DeclaredText {
	const declared = new Map<object, Set<string>>();
	if (text === undefined) return declared;
	if (typeof text !== "object" || text === null || Array.isArray(text))
		wrongText(
			'Expected text to be { <key of tables>: [keys] }, e.g. { User: ["name"] }.',
		);
	for (const [name, keys] of Object.entries(text as object)) {
		const table = Object.hasOwn(tables, name) ? tables[name] : undefined;
		if (table === undefined)
			return wrongText(`text names "${name}", which is not in tables.`);
		if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string"))
			return wrongText(`Expected the text of "${name}" to be a list of keys.`);
		if ((textOfTable.get(table)?.columns.size ?? 0) > 0)
			wrongText(
				`The table of "${name}" has the text given to drizzleTableOf: declare its keys there.`,
			);
		const known = declared.get(table) ?? new Set();
		for (const key of keys as readonly string[]) known.add(key);
		declared.set(table, known);
	}
	return declared;
}

/**
 * The folded columns of the `declared` ones of `table`, for `entity`: those
 * `drizzleTableOf` gave it or, for a table written by hand, those of the keys
 * in `text`, the option of the provider. A column is never taken for one by its
 * name alone: it may hold something of the application. The options of a
 * repository do not matter: every one over the table keeps them, whether it
 * searches them or not.
 */
export function foldedColumnsOf(
	table: object,
	entity: RepositoryContext["entity"],
	declared: Readonly<Record<string, Column>>,
	{
		dialect,
		text,
	}: { readonly dialect: DdlDialect; readonly text: DeclaredText },
): FoldedColumns {
	const folded: Record<string, FoldedColumn> = {};
	const derived = textOfTable.get(table)?.columns;
	for (const [key, property] of derived ?? []) {
		const column = declared[property];
		if (column !== undefined) folded[key] = { property, column };
	}
	// A context made by hand may come without one.
	const { blueprint, options } = entity as Partial<typeof entity>;
	const keys = blueprint?.properties ?? {};
	const sensitive = (options?.sensitive ?? []) as readonly string[];
	for (const key of text.get(table) ?? []) {
		const own = declared[key];
		if (own === undefined)
			return wrongText(`text names "${key}", which is no column of the table.`);
		// Another entity over the table may have no such key: it never writes it.
		if (!Object.hasOwn(keys, key)) continue;
		if (sensitive.includes(key))
			wrongText(`text names "${key}", which is sensitive.`);
		if (orderKindOf(entity, key) !== "text")
			wrongText(`text names "${key}", which does not hold a text.`);
		const name = foldedNameOf(columnNameOf(own, dialect));
		const found = Object.entries(declared).find(
			([, column]) => columnNameOf(column, dialect) === name,
		);
		if (found === undefined)
			return wrongText(
				`text names "${key}", and the table has no column "${name}" for its folded text: add it, a text that may be null.`,
			);
		const [property, column] = found;
		if (
			Object.hasOwn(keys, property) ||
			column.generated !== undefined ||
			column.dataType !== "string"
		)
			wrongText(
				`The column "${name}" cannot keep the folded text of "${key}": it must hold a text, be no key of the entity and not be generated.`,
			);
		folded[key] = { property, column };
	}
	return folded;
}

/** `changes`, by the key of the Drizzle table, with what is kept beside the values of `data` it sets. */
export function withKept<Changes extends Record<string, unknown>>(
	changes: Changes,
	kept: readonly KeptColumn[],
	data: RepositoryData,
	keys?: readonly string[],
): Changes {
	for (const { key, property, of } of kept) {
		if (keys !== undefined && !keys.includes(key)) continue;
		(changes as Record<string, unknown>)[property] = of(data[key]);
	}
	return changes;
}

/** The rows with a value whose folded text was never written. */
export const unfilledOf = (column: Column, folded: Column): SQL[] => [
	isNotNull(column),
	isNull(folded),
];

/** The query builders shared by a database and its transactions. */
// biome-ignore lint/suspicious/noExplicitAny: dialect specific builders
type Executor = any;

/**
 * Refuses a search of the kept columns named by `properties` while the table of
 * `context` has a row with a value and none: the search would miss it without a word.
 * Once none is found the column is not looked at again, as every write keeps it;
 * unless it was found in a `transaction`, which may roll back what filled it.
 */
export async function assertFilled(
	filled: WeakMap<object, Set<string>>,
	exec: Executor,
	context: RepositoryContext,
	{ table, columns, kept }: Mapping,
	properties: ReadonlySet<string>,
	transaction: boolean,
): Promise<void> {
	if (properties.size === 0) return;
	const known = filled.get(table) ?? new Set();
	filled.set(table, known);
	for (const { key, property, column, what } of kept) {
		const own = columns[key];
		if (!properties.has(property) || known.has(property) || own === undefined)
			continue;
		const [row] = await exec
			.select({ found: sql`1` })
			.from(table)
			.where(and(...unfilledOf(own, column)))
			.limit(1);
		if (row !== undefined) {
			throw new InvalidRepositoryQuery({
				source: context.name,
				details: {
					reason: `Rows of "${context.name}" were stored before the ${what} of "${key}" was kept, and a search would miss them: run app.migrate({ mode: "apply" }), which fills it.`,
				},
			});
		}
		if (!transaction) known.add(property);
	}
}

/** A row whose copies are looked for, with the values, in clear, of its encrypted keys by each name they have had. */
interface CopiedRow {
	readonly id: unknown;
	readonly values: Readonly<Record<string, unknown>>;
}

/** What became of the copies of some rows. */
interface CopiesFound {
	/** The ids of the rows whose copies are gone, or would be. */
	readonly cleared: readonly unknown[];
	/** The ids of those that keep what is, or may be, one. */
	readonly left: readonly unknown[];
	/** For each column with such a text, what to do. */
	readonly notes: readonly string[];
}

/**
 * Looks among `rows` for the text that was kept to search their encrypted
 * keys by, and with `apply` sets it to null. What only may be one is left, but
 * for a `destructive` run.
 */
export type CopiesInClear = (
	rows: readonly CopiedRow[],
	options: { readonly apply: boolean; readonly destructive: boolean },
) => Promise<CopiesFound>;

/** A column that, by its name, may hold the text of an encrypted key. */
export interface CopyColumn {
	readonly name: string;
	readonly what: "folded" | "words";
	/** The names of the key whose text it would hold. */
	readonly keys: readonly string[];
}

/**
 * The columns that would have the folded text and the words of `keys`, as
 * `drizzleTableOf` and the option `text` ask for them: none that holds a key
 * of the entity. One of `keys` may be of a key that was renamed. A name alone
 * says that a column may be one, never that it is.
 */
export function copyColumnsOf(
	{ entity, columns }: Pick<Mapping, "entity" | "columns">,
	keys: readonly string[],
	dialect: DdlDialect,
): CopyColumn[] {
	const own = new Set(
		Object.keys(
			(entity as Partial<RepositoryContext["entity"]>).blueprint?.properties ??
				{},
		).map((key) => {
			const column = columns[key];
			return column === undefined ? key : columnNameOf(column, dialect);
		}),
	);
	const found = new Map<string, CopyColumn & { readonly keys: string[] }>();
	for (const key of keys) {
		const column = Object.hasOwn(columns, key) ? columns[key] : undefined;
		const names =
			column === undefined
				? new Set([key, snakeCaseOf(key)])
				: [columnNameOf(column, dialect)];
		for (const base of names)
			for (const [name, what] of [
				[foldedNameOf(base), "folded"],
				[wordsNameOf(base), "words"],
			] as const) {
				if (own.has(name)) continue;
				const known = found.get(name);
				if (known === undefined) found.set(name, { name, what, keys: [key] });
				else known.keys.push(key);
			}
	}
	return [...found.values()];
}

/** The most keys a search has, which share the words of a row. */
const SEARCHED_KEYS = 8;

/** Whether `text` is what a column of `what` keeps of `value`. */
function isCopyOf(
	value: unknown,
	text: string,
	what: CopyColumn["what"],
): boolean {
	if (typeof value !== "string") return false;
	if (what === "folded") return foldText(value) === text;
	// How many keys shared the row is not known: it tells for a long text alone.
	for (let keys = 1; keys <= SEARCHED_KEYS; keys++) {
		const words = searchWordsOf(value, keys);
		if (words === text) return true;
		// More keys leave less of the same words.
		if (!words.startsWith(text)) return false;
	}
	return false;
}

/** The columns the declarations of a table say are the application's, and those they say afora keeps, by SQL name. */
function declaredColumnsOf(
	tables: Iterable<object>,
	text: DeclaredText,
	dialect: DdlDialect,
): { readonly theirs: Set<string>; readonly kept: Set<string> } {
	const theirs = new Set<string>();
	const kept = new Set<string>();
	for (const table of tables) {
		const columns = getTableColumns(table as DrizzleTable) as Record<
			string,
			Column
		>;
		const properties = new Set([
			...(textOfTable.get(table)?.columns.values() ?? []),
			...(searchOfTable.get(table)?.columns.values() ?? []),
		]);
		for (const marker of textOfTable.get(table)?.pending ?? [])
			properties.add(marker);
		const folded = new Set(
			[...(text.get(table) ?? [])].flatMap((key) => {
				const column = columns[key];
				return column === undefined
					? []
					: [foldedNameOf(columnNameOf(column, dialect))];
			}),
		);
		for (const [property, column] of Object.entries(columns)) {
			const name = columnNameOf(column, dialect);
			(properties.has(property) || folded.has(name) ? kept : theirs).add(name);
		}
	}
	return { theirs, kept };
}

/**
 * What finds the copies in clear of `keys`, encrypted by now, a table was left
 * with; `undefined` when it has no column that may be one.
 *
 * A column is afora's when a table given to the provider keeps it, or when it
 * has the index afora makes with it. The text of any other is a copy when it is
 * that of the value of its row. What is neither is told, and emptied by a
 * `destructive` run alone. A column that is declared, or that takes no null, is
 * not written here, and is told when it has a copy.
 */
export async function copiesInClearOf(
	mapping: Mapping,
	{
		dialect,
		tables,
		text,
	}: {
		readonly dialect: DdlDialect;
		readonly tables: Readonly<Record<string, DrizzleTable>>;
		readonly text: DeclaredText;
	},
	run: <Result>(work: (exec: Executor) => Promise<Result>) => Promise<Result>,
	among: (ids: readonly unknown[]) => SQL,
	keys: readonly string[],
): Promise<CopiesInClear | undefined> {
	const { table, dialect: engine } = mapping;
	const { foldName, storedName } = engine;
	const tableName = getTableName(table);
	const schema = schemaOf(table);
	const named = copyColumnsOf(mapping, keys, dialect);
	const there = await run((exec) =>
		engine.textColumns(exec, tableName, schema),
	);
	const candidates = named.filter(({ name }) => there.has(foldName(name)));
	if (candidates.length === 0) return undefined;
	const made = await run((exec) =>
		madeColumnsOf(exec, tableName, candidates, engine, schema),
	);
	const here = declaredColumnsOf([table], text, dialect);
	const { theirs, kept } = declaredColumnsOf(
		[
			table,
			...Object.values(tables).filter(
				(each) =>
					each !== table &&
					getTableName(each) === tableName &&
					schemaOf(each) === schema,
			),
		],
		text,
		dialect,
	);
	const columns = candidates.map((candidate, index) => {
		const { name } = candidate;
		const declared = theirs.has(name);
		const nullable = there.get(foldName(name)) === true;
		return {
			...candidate,
			at: `c${index}`,
			sql: sql.identifier(storedName(name)),
			declared,
			writable: !declared && nullable,
			ours: !declared && nullable && (made.has(name) || kept.has(name)),
		};
	});
	const noteOf = ({ name, keys, declared, writable }: (typeof columns)[0]) => {
		const which = `The column "${name}" of "${tableName}"`;
		const key = keys.at(0);
		// A key of the row the entity does not have, which such a run removes.
		if (here.theirs.has(name))
			return `${which} holds the text of "${key}", which is encrypted, in clear. It is declared in the Drizzle table, so drop it, or run app.migrate({ mode: "apply", destructive: true }), which empties it.`;
		if (writable)
			return `${which} may hold the text of "${key}", which is encrypted, from when it was searched: nothing tells it from a column of yours. If it is yours, rename it, or declare it as a key of the entity; if not, drop it, or run app.migrate({ mode: "apply", destructive: true }), which empties it.`;
		return `${which} holds the text of "${key}", which is encrypted, in clear, and ${declared ? "is declared in the Drizzle table of another entity" : "takes no null"}, so app.migrate does not empty it: drop it, or empty it with a migration of your own.`;
	};
	const id = mapping.columns.id as Column;
	return (rows, { apply, destructive }) =>
		run(async (exec) => {
			const values = new Map(rows.map((row) => [String(row.id), row.values]));
			const found = (await exec
				.select({
					id,
					...Object.fromEntries(
						columns.map(({ at, sql: name }) => [at, sql`${table}.${name}`]),
					),
				})
				.from(table)
				.where(
					and(
						among(rows.map((row) => row.id)),
						or(...columns.map(({ sql: name }) => sql`${name} IS NOT NULL`)),
					),
				)) as readonly Record<string, unknown>[];
			const cleared: unknown[] = [];
			const left: unknown[] = [];
			const notes = new Set<string>();
			const execute = async (statement: SQL) => engine.run(exec, statement);
			const emptied = new Set<(typeof columns)[0]>();
			for (const row of found) {
				const ofRow = values.get(String(row.id)) ?? {};
				const gone: { readonly column: SQL; readonly text: string }[] = [];
				let clears = false;
				let leaves = false;
				for (const column of columns) {
					const { [column.at]: text } = row;
					if (typeof text !== "string") continue;
					if (column.ours) {
						emptied.add(column);
						clears = true;
						continue;
					}
					// It says nothing of any value.
					if (text === "") continue;
					const copy = column.keys.some((key) =>
						isCopyOf(ofRow[key], text, column.what),
					);
					if (column.writable && (copy || destructive)) {
						gone.push({ column: sql`${column.sql}`, text });
						clears = true;
					} else if (column.writable || copy) {
						notes.add(noteOf(column));
						leaves = true;
					}
				}
				if (clears) cleared.push(row.id);
				if (leaves) left.push(row.id);
				if (!apply || gone.length === 0) continue;
				// Only while each still has the text that was looked at.
				await execute(
					sql`UPDATE ${table} SET ${sql.join(
						gone.map(({ column }) => sql`${column} = NULL`),
						sql`, `,
					)} WHERE ${and(
						among([row.id]),
						...gone.map(({ column, text }) => sql`${column} = ${text}`),
					)}`,
				);
			}
			if (apply && emptied.size > 0) {
				const names = [...emptied].map((column) => column.sql);
				await execute(
					sql`UPDATE ${table} SET ${sql.join(
						names.map((name) => sql`${name} = NULL`),
						sql`, `,
					)} WHERE ${and(
						among(cleared),
						or(...names.map((name) => sql`${name} IS NOT NULL`)),
					)}`,
				);
			}
			return { cleared, left, notes: [...notes] };
		});
}

export interface FillOptions {
	/** `false` counts the rows and writes nothing. Defaults to `true`. */
	readonly apply?: boolean;
	/** The rows read at a time. Defaults to 500. */
	readonly pageSize?: number;
}

/** What `fillFolded` needs of the provider. */
interface Filling {
	readonly context: RepositoryContext;
	readonly mapping: Mapping;
	readonly dialect: DdlDialect;
	readonly run: <Result>(
		work: (exec: Executor) => Promise<Result>,
	) => Promise<Result>;
	/** The rows whose `column` holds `value`, byte for byte, or none when it is missing. */
	readonly equals: (column: Column, value: unknown) => SQL;
	/** The rows after `id`, in the order of `byId`. */
	readonly after: (id: unknown) => SQL;
	readonly byId: SQL;
}

/** How many times a row that keeps changing is read again before the run fails. */
const FILL_ATTEMPTS = 100;

/**
 * Writes the folded text and the words of every row that lacks them or has those of another
 * value, a page of rows at a time by id, deleted and expired ones and those of
 * every tenant included. A row is written only while it still holds the values
 * read, as the application may be writing, and is read again otherwise. Gives
 * how many rows it wrote, or would have.
 */
export async function fillFolded(
	{ context, mapping, dialect, run, equals, after, byId }: Filling,
	{ apply = true, pageSize = 500 }: FillOptions = {},
): Promise<number> {
	const { table, dialect: engine } = mapping;
	const id = mapping.columns.id as Column;
	const existing = new Set(
		await run((exec) =>
			engine.existingColumns(exec, getTableName(table), schemaOf(table)),
		),
	);
	const keys = mapping.kept.map((kept) => {
		const name = columnNameOf(kept.column, dialect);
		return {
			...kept,
			own: mapping.columns[kept.key] as Column,
			name,
			/** Whether the database has the column by now. */
			there: existing.has(engine.storedName(name)),
		};
	});
	const lacking = keys.find(({ there }) => !there);
	if (apply && lacking !== undefined) {
		throw new InvalidRepositoryDeclaration({
			source: context.name,
			details: {
				reason: `The table "${getTableName(table)}" has no column "${lacking.name}" for the ${lacking.what}: add it, a text that may be null, with drizzle-kit or a migration of your own, or give the provider migrations: "apply".`,
			},
		});
	}
	const selection = Object.fromEntries([
		["id", id],
		...keys.flatMap(({ own, column, there }, at) => [
			[`own${at}`, own],
			...(there ? [[`kept${at}`, column]] : []),
		]),
	]);
	const read = (where: SQL | undefined, limit: number) =>
		run(
			async (exec) =>
				(await exec
					.select(selection)
					.from(table)
					.where(where)
					.orderBy(byId)
					.limit(limit)) as Record<string, unknown>[],
		);
	/** The columns of `row` to write, by their key in the Drizzle table. */
	const changesOf = (row: Record<string, unknown>) =>
		Object.fromEntries(
			keys.flatMap(({ property, of }, at) => {
				const wanted = of(row[`own${at}`]);
				return wanted === (row[`kept${at}`] ?? null)
					? []
					: [[property, wanted]];
			}),
		);
	const write = (row: Record<string, unknown>, changes: object) =>
		written(row, changes).catch((error: unknown) => {
			const { code } =
				(error as { details?: { code?: unknown } })?.details ?? {};
			// MySQL and MariaDB: folding can make a text longer than its column.
			if (code === "ER_DATA_TOO_LONG")
				throw new InvalidRepositoryDeclaration({
					source: context.name,
					details: {
						reason: `The folded text of the row "${String(row.id)}" is longer than its column in the table "${getTableName(table)}": shorten the text, or give the key a longer maxLength, then run app.migrate again.`,
					},
				});
			// Postgres: the entry is too long for an index.
			if (code !== "54000") throw error;
			const names = keys
				.filter(({ property }) => Object.hasOwn(changes, property))
				.map(({ name }) => `"${name}"`);
			throw new InvalidRepositoryDeclaration({
				source: context.name,
				details: {
					reason: `The folded text of the row "${String(row.id)}" (${names.join(", ")}) is too long for an index of the table "${getTableName(table)}", about 2,700 bytes on Postgres: shorten it, or drop the index with startsWith, then run app.migrate again.`,
				},
			});
		});
	/** The row, while it holds what was read of it. */
	const unchanged = (row: Record<string, unknown>) =>
		and(
			equals(id, row.id),
			...keys.map(({ own }, at) => equals(own, row[`own${at}`])),
		);
	const written = (row: Record<string, unknown>, changes: object) =>
		engine.returning ? returned(row, changes) : locked(row, changes);
	// Without `RETURNING`, the row is held and read first: how many rows a
	// statement says it changed tells nothing.
	const locked = (row: Record<string, unknown>, changes: object) =>
		run((exec) =>
			inOneTransaction(exec, async (tx: Executor) => {
				const [held] = (await tx
					.select({ id })
					.from(table)
					.where(unchanged(row))
					.for("update")) as unknown[];
				if (held === undefined) return false;
				await tx.update(table).set(changes).where(equals(id, row.id));
				return true;
			}),
		);
	const returned = (row: Record<string, unknown>, changes: object) =>
		run(
			async (exec) =>
				(
					(await exec
						.update(table)
						.set(changes)
						.where(unchanged(row))
						.returning({ id })) as unknown[]
				).length > 0,
		);
	let count = 0;
	let where: SQL | undefined;
	for (;;) {
		const rows = await read(where, pageSize);
		for (const found of rows) {
			let row: Record<string, unknown> | undefined = found;
			for (let attempt = 1; row !== undefined; attempt++) {
				const changes = changesOf(row);
				if (Object.keys(changes).length === 0) break;
				if (!apply || (await write(row, changes))) {
					count += 1;
					break;
				}
				if (attempt >= FILL_ATTEMPTS) {
					throw new InvalidRepositoryDeclaration({
						source: context.name,
						details: {
							reason: `The row "${String(row.id)}" changed each of the ${FILL_ATTEMPTS} times its folded text was about to be written: run app.migrate again while fewer calls write that row.`,
						},
					});
				}
				[row] = await read(equals(id, row.id), 1);
			}
		}
		const last = rows.at(-1);
		if (last === undefined || rows.length < pageSize) return count;
		where = after(last.id);
	}
}
