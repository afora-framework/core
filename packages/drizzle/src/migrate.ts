import { EntitySettings, InvalidRepositoryDeclaration } from "@afora/core";
import {
	ENTITY_IDENTITY_KEYS,
	type RepositoryContext,
} from "@afora/core/adapters";
import { type Column, getTableColumns, getTableName, sql } from "drizzle-orm";
import {
	columnNameOf,
	createStatementsOf,
	type DdlDialect,
	declaredIndexesOf,
	defaultOf,
	foreignKeysOf,
	indexStatementsOf,
	labelOf,
	type MoreUnique,
	referencedTablesOf,
	schemaOf,
	type TableIndex,
} from "./create-table";
import {
	dialectOfDb,
	dialectOfTable,
	rowsOf,
	type SqlDialect,
} from "./dialect";
import { driverFailure, shielded } from "./driver-error";
import {
	type CopyColumn,
	copyColumnsOf,
	foldedColumnsOf,
	type KeptColumn,
	keptColumnsOf,
} from "./folded";
import { distinctUniqueNameOf, uniqueNameOf } from "./names";
import {
	type DrizzleProviderOptions,
	type DrizzleTable,
	entityNameOf,
	mappingOf,
	type Settings,
	tableOf,
	versionPropertyOf,
} from "./provider";
import { searchOfTable, textOfTable } from "./scope-registry";
import {
	drizzleSequencesTable,
	SEQUENCES_TABLE,
	sequencesDdlOf,
} from "./sequences";
import type { Turn } from "./turns";
import { dropSearchOf, searchStatementsOf } from "./words";

/**
 * The part of a `SchemaPlan` of `@afora/core` the provider reads, written out
 * so the package keeps building against versions of the core without it.
 */
interface MigrationPlan {
	readonly entity: string;
	readonly changes: readonly {
		readonly key?: string;
		readonly change: string;
		readonly from?: string;
	}[];
	readonly destructive: boolean;
}

/**
 * What `migrate` gives `app.migrate`: `{ deferred: true }` when the DDL was
 * not run on the database (written to a file), so the backfill waits for it,
 * and the `notes` on what a plan asked for and was not done.
 * Written out like `MigrationPlan`, for versions of the core without it.
 */
type MigrationResult =
	| undefined
	| { readonly deferred?: true; readonly notes?: readonly string[] };

/**
 * A plan `app.migrate` applied, as the journal keeps it: the
 * `MigrationJournalEntry` of `@afora/core`, written out like `MigrationPlan`.
 */
interface MigrationJournalEntry {
	readonly entity: string;
	readonly plan: MigrationPlan;
	readonly checksum: string;
	readonly appliedAt: string;
}

/** The journal of a provider with `migrations: "apply"`. */
export interface MigrationJournal {
	applied(
		entity: string,
		checksum: string,
		context?: RepositoryContext,
	): Promise<boolean>;
	record(entry: MigrationJournalEntry): Promise<void>;
}

/** What the table keeps of a text, as the names of its columns and indexes end. */
const KEPT = ["folded", "words"] as const;

/** The name of the index of `table` over the rows whose text is still to be kept. */
export const pendingNameOf = (
	table: string,
	key: string,
	what: (typeof KEPT)[number],
): string => `${table}_${snakeCaseOf(key)}_${what}_pending`;

/** Whether `index` is that of the words of a key of `table`. */
const isPendingWords = (index: string, table: string): boolean =>
	index.startsWith(`${table}_`) && index.endsWith("_words_pending");

/** The DDL of a plan, and notes on what it leaves to a migration of your own. */
interface Migration {
	readonly statements: readonly string[];
	readonly notes: readonly string[];
	/** What the plan asked for and was not done, for the report of `app.migrate`. */
	readonly undone: readonly string[];
	/** The names of the indexes created. */
	readonly created: readonly string[];
	/** What the copies of renamed keys do to the columns and indexes. */
	readonly copies: CopyChanges;
}

/** The names that go when a copy of text moves with its key: the new one, or none. */
interface CopyChanges {
	readonly columns: Map<string, string | undefined>;
	readonly indexes: Map<string, string | undefined>;
}

/** `names` as they are once `changes` have run, compared by `fold`. */
function renamedIn(
	names: readonly string[],
	changes: ReadonlyMap<string, string | undefined>,
	fold: (name: string) => string,
): string[] {
	const by = new Map(
		[...changes].map(([from, to]) => [fold(from), to] as const),
	);
	return names.flatMap((name) => {
		if (!by.has(fold(name))) return [name];
		const to = by.get(fold(name));
		return to === undefined ? [] : [to];
	});
}

/** The input of `migrationOf`: one table as declared and as the database has it. */
interface MigrationInput {
	readonly table: string;
	/** The dialect of the table. */
	readonly engine: SqlDialect;
	readonly dialect: DdlDialect;
	/** The columns of the Drizzle table, by key. */
	readonly columns: Readonly<Record<string, Column>>;
	/** The indexes the table has. */
	readonly indexes: readonly TableIndex[];
	/** The names in use in the database and in the file, of any table. */
	readonly taken: ReadonlySet<string>;
	/** The unique keys of the entity. */
	readonly unique: readonly string[];
	/** The keys of its blueprint, those the lock records. */
	readonly fields?: ReadonlySet<string>;
	/** The keys the entity says it got after tables could have been made for it. */
	readonly addedKeys?: readonly string[] | undefined;
	/** The SQL names of the columns the table has in the database. */
	readonly existing: readonly string[];
	/** Their SQL types, by the name as compared, where a unique key depends on it. */
	readonly types?: ReadonlyMap<string, string>;
	/** The column and the index of the text of `key` that is kept, as the table declares them. */
	readonly copyOf?: (
		key: string,
		what?: (typeof KEPT)[number],
	) => { readonly column: string; readonly index: string } | undefined;
	readonly plan: MigrationPlan;
	/** The key of the scope of the repository, whose column makes each unique key unique within a tenant. */
	readonly scope?: string;
	/** Whether the DDL goes to a file (notes) rather than the database (errors). */
	readonly file: boolean;
	/** The key of the Drizzle table holding the schema version, when `context.schema` is set. */
	readonly schemaVersion?: { readonly column?: string; readonly name: string };
}

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: { reason },
	});
}

const isLowerOrDigit = (char: string): boolean =>
	(char >= "a" && char <= "z") || (char >= "0" && char <= "9");
const isUpper = (char: string): boolean => char >= "A" && char <= "Z";

/**
 * `key` in snake_case, as Drizzle's `casing: "snake_case"` names its column.
 * The words are those of `/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g`, found in
 * one pass so the time stays linear in the length of the key.
 */
export function snakeCaseOf(key: string): string {
	const words: string[] = [];
	const end = key.length;
	let start = 0;
	while (start < end) {
		const char = key.charAt(start);
		let next = start + 1;
		if (isLowerOrDigit(char)) {
			while (next < end && isLowerOrDigit(key.charAt(next))) next++;
		} else if (isUpper(char)) {
			while (next < end && isUpper(key.charAt(next))) next++;
			const lower = key.charAt(next);
			if (next < end && lower >= "a" && lower <= "z") {
				if (next - start > 1) next--;
				else while (next < end && isLowerOrDigit(key.charAt(next))) next++;
			}
		} else {
			start = next;
			continue;
		}
		words.push(key.slice(start, next).toLowerCase());
		start = next;
	}
	return words.join("_");
}

/**
 * The definition of an added column: its SQL type, nullable unless it is
 * `notNull` with a `default` that fills the rows already stored.
 */
function definitionOf(input: MigrationInput, column: Column): string {
	const type = column.getSQLType();
	if (!isFilled(column)) return type;
	const fill = input.engine.defaultClause(
		column,
		defaultOf(input.table, column, input.dialect),
	);
	return column.notNull
		? `${type} NOT NULL DEFAULT ${fill}`
		: `${type} DEFAULT ${fill}`;
}

/** Whether the database fills an added column in the rows already stored. */
const isFilled = (column: Column): boolean =>
	column.default !== undefined && column.default !== null;

/** A repository of the application, by what its table needs of it. */
type Related = Pick<RepositoryContext, "entity" | "name" | "unique" | "scope">;

/** The SQL name of each column of a Drizzle table, by key. */
const columnNamesOf = (
	columns: Readonly<Record<string, Column>>,
	dialect: DdlDialect,
	engine: SqlDialect,
): Map<string, string> =>
	new Map(
		Object.entries(columns).map(([key, column]) => [
			key,
			engine.storedName(columnNameOf(column, dialect)),
		]),
	);

/** The columns that make `key` unique: within the tenant, but for the id. */
function uniqueColumnsOf(
	key: string,
	scope: string | undefined,
	names: ReadonlyMap<string, string>,
): string[] {
	const name = names.get(key) ?? key;
	return scope === undefined || key === scope || key === "id"
		? [name]
		: [names.get(scope) ?? scope, name];
}

/** The unique indexes of a table while a plan changes it. */
interface UniqueKeys {
	/** The statement for a unique index on `columns`, unless there is one. */
	add(columns: readonly string[]): string[];
	/** The statements that drop those on `columns`, by the names given here. */
	drop(columns: readonly string[]): string[];
	rename(from: string, to: string): void;
	readonly created: readonly string[];
	/** Those on the columns dropped that are not of the key. */
	readonly kept: readonly string[];
	/** Forgets those that another statement drops. */
	forget(names: ReadonlySet<string>): void;
}

/**
 * The unique indexes of the table of `input`, told apart by the columns they
 * are on. The name alone does not: two tables may give the same one
 * (`user` + `account_email`, `user_account` + `email`), and Postgres keeps its
 * first 63 bytes only. One that is partial or on an expression makes no key
 * unique: it is of the developer, never counted and never dropped.
 */
function uniqueKeysOf(
	input: Pick<MigrationInput, "table" | "engine" | "indexes" | "taken">,
): UniqueKeys {
	const { quote, foldName: fold, madeName } = input.engine;
	const table = quote(input.table);
	const taken = new Set([...input.taken].map(fold));
	let indexes = input.indexes.filter((index) => index.unique);
	const created: string[] = [];
	const kept: string[] = [];
	const isOn = (index: TableIndex, columns: readonly string[]) =>
		index.columns.length === columns.length &&
		columns.every((column) =>
			index.columns.some(
				(each) => each !== null && fold(each) === fold(column),
			),
		);
	return {
		created,
		kept,
		forget(names) {
			indexes = indexes.filter((index) => !names.has(index.name));
		},
		add(columns) {
			const usual = uniqueNameOf(input.table, columns);
			if (indexes.some((index) => !index.partial && isOn(index, columns)))
				return [];
			const name = [usual, distinctUniqueNameOf(input.table, columns)]
				.map(madeName)
				.find((each) => !taken.has(fold(each)));
			if (name === undefined)
				return invalid(
					`The unique index of "${columns.join('", "')}" of the table "${input.table}" needs a name, and another one has "${usual}": create it with a migration of your own.`,
				);
			taken.add(fold(name));
			created.push(name);
			indexes.push({
				name,
				unique: true,
				partial: false,
				columns,
				kind: "index",
			});
			return [
				input.engine.addUniqueIndex(
					quote(name),
					table,
					columns.map((column) => quote(column)).join(", "),
				),
			];
		},
		drop(columns) {
			const usual = fold(madeName(uniqueNameOf(input.table, columns)));
			const statements: string[] = [];
			indexes = indexes.filter((index) => {
				const named = fold(index.name) === usual;
				if (!isOn(index, columns) || index.kind === "primary") return true;
				if (
					index.partial ||
					index.kind === "inline" ||
					(!named && !fold(index.name).endsWith("_unique"))
				) {
					kept.push(index.name);
					return true;
				}
				statements.push(
					index.kind === "constraint"
						? `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${quote(index.name)};`
						: input.engine.dropIndex(quote(index.name), table),
				);
				return false;
			});
			return statements;
		},
		rename(from, to) {
			indexes = indexes.map((index) => ({
				...index,
				columns: index.columns.map((column) =>
					column !== null && fold(column) === fold(from) ? to : column,
				),
			}));
		},
	};
}

/** What an entity of afora names the optional keys it got later by. */
const ADDED_KEYS = Symbol.for("afora.addedKeys");

/**
 * The DDL of the structural changes of `plan` on one table, against the
 * columns it has: an added key is an `ADD COLUMN` of its Drizzle column, a
 * renamed one a `RENAME COLUMN` from its previous key, a removed one a
 * `DROP COLUMN` only when `plan.destructive`, a new unique key a unique index
 * (and a removed one drops it, as an index or, on Postgres, a constraint),
 * and the schema version gets its column. A column has the name the database
 * gives it (`casing`); that of a key the Drizzle table no longer has is found
 * by the key as it is, with the casing or in snake_case, and never is one
 * another key uses; a column is dropped only when it is named as the key, since
 * any other may be something else. When the table has none of a renamed key, the
 * new column is added empty with a note in a file, and the migration is refused when
 * applied, since the values would be lost. What is applied already is
 * skipped, so it can run again. Nested keys live in JSON columns and other
 * changes (types, constraints) in the data: the upgrade on read and the
 * backfill handle them.
 *
 * A column the table lacks that no change adds is refused, not guessed: there
 * is no lock, or it is not that of the shape the table has. Those of
 * `addedKeys` are added with or without one.
 */
function migrationOf(input: MigrationInput): Migration {
	const { columns, dialect, plan, engine, scope } = input;
	const { quote, foldName: fold, storedName } = engine;
	const table = quote(input.table);
	/** The columns of the table: their names in it, by the name as compared. */
	const existing = new Map(input.existing.map((name) => [fold(name), name]));
	const statements: string[] = [];
	const notes: string[] = [];
	const undone: string[] = [];
	const uniques = uniqueKeysOf(input);
	const copies: CopyChanges = { columns: new Map(), indexes: new Map() };
	/** The name a renamed column has in the database, by its new one. */
	const renamed = new Map<string, string>();
	const skip = (change: string) =>
		notes.push(
			`${change} is left to the upgrade on read and the backfill, or a migration of your own.`,
		);
	const leave = (note: string) => {
		notes.push(note);
		undone.push(note);
	};
	const names = columnNamesOf(columns, dialect, engine);
	const inUse = new Set([...names.values()].map(fold));
	/** The names the column of a key no longer in the Drizzle table may have. */
	const formerNamesOf = (key: string): string[] => {
		const cased = dialect.casing?.convert?.(key) ?? key;
		return [
			...new Set(
				[cased, key, snakeCaseOf(key)].map((name) => storedName(name)),
			),
		];
	};
	/** The column such a key left in the table, unless another key uses it. */
	const formerOf = (key: string): string | undefined => {
		const found = formerNamesOf(key)
			.map(fold)
			.find((name) => existing.has(name) && !inUse.has(name));
		return found === undefined ? undefined : existing.get(found);
	};
	const transactional = engine.transactionalDdl;
	/*
	 * Where a run can stop between two statements, a unique index is dropped
	 * once those of the plan are made: one that cannot be made leaves the old.
	 */
	const drops = transactional ? statements : [];
	/** Drops its unique index alone and, in a scoped repository, within the tenant. */
	const dropUnique = (key: string, name: string) => {
		drops.push(...uniques.drop([name]));
		const within = uniqueColumnsOf(key, scope, names);
		if (within.length > 1) drops.push(...uniques.drop(within));
	};
	/** The generated column that marks the rows of the folded text of `column` still to be filled. */
	const markerOf = (column: string, what: (typeof KEPT)[number] = "folded") =>
		existing.get(fold(engine.madeName(`${column}_${what}_pending`)));
	/*
	 * One statement drops the column of a removed key with what is kept of it
	 * and their indexes, so that a run that stops has done all of it or none:
	 * MySQL would leave a unique index over the other columns alone, which
	 * holds what was never declared.
	 */
	const dropColumns = (gone: readonly string[]) => {
		const left = new Set(gone.map(fold));
		const over = input.indexes.filter(
			(index) =>
				index.kind !== "primary" &&
				index.columns.some((each) => each !== null && left.has(fold(each))),
		);
		for (const index of over) {
			const others = index.columns.filter(
				(each) => each === null || !left.has(fold(each)),
			);
			if (!index.unique || others.length === 0) continue;
			const own =
				fold(index.name).endsWith("_unique") ||
				fold(index.name) ===
					fold(
						engine.madeName(
							uniqueNameOf(input.table, index.columns as string[]),
						),
					);
			const needed = others.some((each) =>
				input.unique.some(
					(key) => each !== null && fold(names.get(key) ?? key) === fold(each),
				),
			);
			if (!own || needed)
				invalid(
					`The unique index "${index.name}" of the table "${input.table}" is over a removed column and others, which it cannot stay over alone: drop it with a migration of your own, then run app.migrate again.`,
				);
		}
		const dropped = new Set(over.map((index) => index.name));
		uniques.forget(dropped);
		statements.push(
			`ALTER TABLE ${table} ${[
				...[...dropped].map((name) => `DROP INDEX ${quote(name)}`),
				...gone.map((column) => `DROP COLUMN ${quote(column)}`),
			].join(", ")};`,
		);
	};
	/*
	 * Over a column longer than an index takes, MySQL makes no unique key and
	 * MariaDB one of hashes, without saying: the column is changed first.
	 */
	const assertUniqueTakes = (on: readonly string[]) => {
		let characters = 0;
		for (const name of on) {
			const type = input.types?.get(fold(renamed.get(fold(name)) ?? name));
			if (type === undefined) continue;
			characters += Number(/^(?:var)?char\((\d+)\)/i.exec(type)?.[1] ?? 0);
			if (!/^(?:(?:tiny|medium|long)?(?:text|blob)|json)/i.test(type)) continue;
			refuseType(name, `is ${type}`);
		}
		// 4 bytes a character, of the 3072 of an index.
		if (characters > 768)
			refuseType(
				on.at(-1) as string,
				`and those with it take ${characters} characters`,
			);
	};
	const refuseType = (name: string, why: string): never => {
		const key = [...names].find(([, each]) => fold(each) === fold(name))?.[0];
		const column = columns[key as string] as Column;
		const declared = column.getSQLType();
		const change = isFilled(column)
			? definitionOf(input, column)
			: `${declared}${column.notNull ? " NOT NULL" : ""}`;
		return invalid(
			`The column "${name}" of the table "${input.table}" ${why}, so MySQL makes no unique key over it and MariaDB one of hashes. ${
				/^varchar/i.test(declared)
					? `Change it first, with a migration of your own: ALTER TABLE ${table} MODIFY ${quote(name)} ${change}; It changes nothing while a stored value is longer than the column takes. Then run app.migrate again.`
					: `Declare it as a varchar in your table, change the column with a migration of your own, then run app.migrate again.`
			}`,
		);
	};
	/** Drops the indexes over `columns` that are not unique, and `named`: SQLite drops no column an index is on. */
	const dropIndexes = (
		columns: readonly string[],
		named: readonly string[],
	) => {
		if (engine.dropsIndexesOfColumn) return;
		const over = input.indexes.filter(
			(index) =>
				index.kind === "index" &&
				!index.unique &&
				index.columns.some((each) => each && columns.includes(each)),
		);
		for (const index of new Set([...named, ...over.map((each) => each.name)]))
			statements.push(`DROP INDEX IF EXISTS ${quote(index)};`);
	};
	/**
	 * The text kept of the column `source`, renamed with its key `from`: it takes
	 * the name the table declares for `key`, or goes, so that no text is left
	 * behind. Its index of the rows to fill, named by the key, is made again.
	 */
	const moveKept = (source: string, from: string, key: string) => {
		for (const what of KEPT) {
			const pending = pendingNameOf(input.table, from, what);
			const copy = existing.get(fold(`${source}_${what}`));
			if (
				copy === undefined ||
				inUse.has(fold(copy)) ||
				!input.indexes.some((index) => fold(index.name) === fold(pending))
			)
				continue;
			const next = input.copyOf?.(key, what)?.column;
			if (next === undefined || existing.has(fold(next))) {
				dropIndexes([copy], [pending]);
				statements.push(`ALTER TABLE ${table} DROP COLUMN ${quote(copy)};`);
				copies.columns.set(copy, undefined);
			} else {
				statements.push(
					`DROP INDEX IF EXISTS ${quote(pending)};`,
					`ALTER TABLE ${table} RENAME COLUMN ${quote(copy)} TO ${quote(next)};`,
				);
				existing.set(fold(next), next);
				copies.columns.set(copy, next);
			}
			// Made again under the name of the new key.
			copies.indexes.set(pending, undefined);
			existing.delete(fold(copy));
		}
	};
	/** The unique keys to add, after the changes that may add their columns. */
	const added = new Set<string>();
	const add = (key: string) => {
		const column = columns[key];
		const name = names.get(key);
		if (column === undefined || name === undefined) {
			return invalid(
				`"${key}" was added to ${plan.entity}, but its Drizzle table has no column for it: declare the column first.`,
			);
		}
		if (existing.has(fold(name))) return;
		statements.push(
			`ALTER TABLE ${table} ADD COLUMN ${quote(name)} ${definitionOf(input, column)};`,
		);
		existing.set(fold(name), name);
	};
	// Removals first where each statement commits: they drop indexes of their own.
	const changes = transactional
		? plan.changes
		: [...plan.changes].sort(
				(first, second) =>
					Number(second.change === "removed") -
					Number(first.change === "removed"),
			);
	for (const change of changes) {
		const { key } = change;
		if (key === undefined || key.includes(".")) {
			if (change.change !== "metadata")
				skip(`${change.change}${key ? ` of "${key}"` : ""}`);
			continue;
		}
		switch (change.change) {
			case "added-required":
			case "added-optional":
				add(key);
				if (!input.unique.includes(key)) break;
				if (isFilled(columns[key] as Column))
					leave(
						`"${key}" is a new unique key whose column has a default, the same for every row stored: give the rows values of their own and add its unique index with a migration of your own.`,
					);
				else added.add(key);
				break;
			case "renamed": {
				const from = change.from;
				const to = names.get(key) ?? key;
				if (from === undefined) {
					skip(`renamed "${key}"`);
					break;
				}
				if (existing.has(fold(to))) break;
				const source = formerOf(from);
				if (source !== undefined) {
					const marker = engine.pendingDefinition && markerOf(source);
					if (marker === undefined) {
						statements.push(
							`ALTER TABLE ${table} RENAME COLUMN ${quote(source)} TO ${quote(to)};`,
						);
					} else {
						/*
						 * The generated column names the one renamed and its copy, so
						 * it is made again, in the same statement. The copy takes the
						 * new name with it, or goes when the key is no text now.
						 */
						const index = input.indexes.find((each) =>
							each.columns.some(
								(column) => column !== null && fold(column) === fold(marker),
							),
						)?.name;
						const copy = existing.get(fold(`${source}_folded`));
						const next = input.copyOf?.(key);
						statements.push(
							`ALTER TABLE ${table} ${[
								...(index === undefined ? [] : [`DROP INDEX ${quote(index)}`]),
								`DROP COLUMN ${quote(marker)}`,
								`RENAME COLUMN ${quote(source)} TO ${quote(to)}`,
								...(copy === undefined
									? []
									: next === undefined
										? [`DROP COLUMN ${quote(copy)}`]
										: [
												`RENAME COLUMN ${quote(copy)} TO ${quote(next.column)}`,
												`ADD COLUMN ${quote(engine.madeName(`${next.column}_pending`))} ${engine.pendingDefinition?.(to, next.column)}`,
												`ADD KEY ${quote(next.index)} (${quote(engine.madeName(`${next.column}_pending`))})`,
											]),
							].join(", ")};`,
						);
						copies.columns.set(marker, next && `${next.column}_pending`);
						if (copy !== undefined) copies.columns.set(copy, next?.column);
						if (index !== undefined) copies.indexes.set(index, next?.index);
						existing.delete(fold(marker));
						if (copy !== undefined) existing.delete(fold(copy));
						if (copy !== undefined && next !== undefined) {
							existing.set(fold(next.column), next.column);
							const made = engine.madeName(`${next.column}_pending`);
							existing.set(fold(made), made);
						}
					}
					existing.delete(fold(source));
					existing.set(fold(to), to);
					renamed.set(fold(to), source);
					uniques.rename(source, to);
					moveKept(source, from, key);
					break;
				}
				const missing = formerNamesOf(from)
					.map((name) => `"${name}"`)
					.join(" or ");
				if (!input.file) {
					invalid(
						`"${key}" of ${plan.entity} was renamed from "${from}", but the table "${input.table}" has no column ${missing} to rename: rename it with a migration of your own, or use migrations: { file } to add "${to}" empty.`,
					);
				}
				notes.push(
					`renamed "${key}" from "${from}": the table has no column ${missing}, so "${to}" is added empty; move the values with a migration of your own.`,
				);
				add(key);
				break;
			}
			case "removed": {
				if (!plan.destructive) {
					skip(`removed "${key}" (destructive)`);
					break;
				}
				const name = storedName(key);
				if (inUse.has(fold(name))) {
					leave(
						`removed "${key}": the column "${name}" of the table "${input.table}" is kept, since another key uses it.`,
					);
					break;
				}
				const stored = existing.get(fold(name));
				if (stored !== undefined) {
					// SQLite drops no column an index is on; Postgres drops both.
					if (!engine.dropsIndexesOfColumn) dropUnique(key, name);
					// What is kept of its text goes with it: the index of the rows
					// still to be filled tells it from a column of the application.
					const kept = KEPT.flatMap((what) => {
						const pending = fold(
							engine.madeName(pendingNameOf(input.table, key, what)),
						);
						const column = existing.get(fold(`${stored}_${what}`));
						return column !== undefined &&
							!inUse.has(fold(column)) &&
							input.indexes.some((index) => fold(index.name) === pending)
							? [{ pending, column }]
							: [];
					});
					const gone = [stored, ...kept.map(({ column }) => column)];
					if (!transactional) {
						const marked = KEPT.flatMap((what) => {
							const column = existing.get(fold(`${stored}_${what}`));
							const marker = markerOf(stored, what);
							return column !== undefined &&
								marker !== undefined &&
								!inUse.has(fold(column))
								? [marker, column]
								: [];
						});
						const all = [...new Set([...marked, ...gone.slice(1), stored])];
						dropColumns(all);
						for (const column of all) existing.delete(fold(column));
						break;
					}
					dropIndexes(
						gone,
						kept.map(({ pending }) => pending),
					);
					for (const column of gone) {
						statements.push(
							`ALTER TABLE ${table} DROP COLUMN ${quote(column)};`,
						);
						existing.delete(fold(column));
					}
					break;
				}
				// A guess could drop the values of another column.
				const near = formerOf(key);
				leave(
					`removed "${key}": the table "${input.table}" has no column "${name}", so none is dropped${near === undefined ? "" : ` ("${near}" may be its column)`}. If its column has another SQL name, drop it with a migration of your own.`,
				);
				break;
			}
			case "unique-added":
				added.add(key);
				break;
			case "unique-removed": {
				const name = names.get(key) ?? key;
				const still = input.unique.map((each) => fold(names.get(each) ?? each));
				if (!still.includes(fold(name))) dropUnique(key, name);
				break;
			}
			case "metadata":
			case "made-optional":
			case "loosened":
				break;
			default:
				skip(`${change.change} of "${key}"`);
		}
	}
	for (const key of added) {
		const on = uniqueColumnsOf(key, scope, names);
		if (on.length > 1 && !existing.has(fold(on[0] as string))) {
			invalid(
				`${plan.entity} is scoped by "${scope}", but its table has no column "${on[0]}": add it (and fill it) before the unique index of "${key}", see the README.`,
			);
		}
		// SQLite reads an unknown column as a text: one row would fill the index.
		if (!existing.has(fold(on.at(-1) as string)))
			invalid(
				`"${key}" is a unique key of ${plan.entity}, but the table "${input.table}" has no column "${on.at(-1)}": add it before its unique index.`,
			);
		const made = uniques.add(on);
		if (made.length > 0) assertUniqueTakes(on);
		statements.push(...made);
	}
	if (!transactional) statements.push(...drops);
	for (const name of uniques.kept)
		leave(
			`the unique index "${name}" of the table "${input.table}" is kept, as it is partial, has a name of your own or was made by SQLite with the table: drop it with a migration of your own.`,
		);
	const version = input.schemaVersion;
	if (version !== undefined) {
		if (version.column === undefined) {
			invalid(
				`${plan.entity} has a schema version, but its Drizzle table has no "${version.name}" column to hold it: declare one (an integer).`,
			);
		}
		add(version.column);
	}
	// Those of an entity of afora, which no application has a lock to add.
	for (const key of input.addedKeys ?? []) {
		const column = columns[key];
		if (column !== undefined && !column.notNull) add(key);
	}
	const lacking = [...names].filter(([, name]) => !existing.has(fold(name)));
	const named = (missing: typeof lacking) =>
		missing.map(([, name]) => `"${name}"`).join(", ");
	// The lock has the keys of the blueprint alone, so no plan adds the others.
	const locked = lacking.filter(([key]) => input.fields?.has(key) ?? true);
	const unlocked = lacking.filter((each) => !locked.includes(each));
	if (lacking.length > 0)
		invalid(
			[
				`The table "${input.table}" of ${plan.entity} has no column ${named(lacking)}, and no change of the plan adds ${lacking.length === 1 ? "it" : "them"}.`,
				...(locked.length === 0
					? []
					: [
							`For ${named(locked)}, give app.migrate({ lock }) the lock of the shape the table has, which "afora schema lock" writes before the entity changes, or use a migration of your own.`,
						]),
				...(unlocked.length === 0
					? []
					: [
							`For ${named(unlocked)}, use a migration of your own: the lock does not record ${unlocked.length === 1 ? "it" : "them"}, as ${unlocked.length === 1 ? "it is no key" : "they are no keys"} of the blueprint (the version or the expiry of the entity, for instance).`,
						]),
				`When another entity over the same table adds ${lacking.length === 1 ? "it" : "them"}, migrate that one first, with entities: ["<its name>"].`,
			].join(" "),
		);
	return { statements, notes, undone, created: uniques.created, copies };
}

/**
 * The names of `columns` that afora made: those `table` has the index of the
 * rows to fill for, which is over the ids and partial. Its name alone is no
 * sign of it.
 */
export async function madeColumnsOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: string,
	columns: readonly CopyColumn[],
	engine: SqlDialect,
	schema?: string,
): Promise<ReadonlySet<string>> {
	const pending = new Set(
		(await engine.existingIndexes(db, table, schema))
			.filter((index) => engine.marksPending(index))
			.map(({ name }) => engine.foldName(name)),
	);
	return new Set(
		columns
			.filter(({ keys, what }) =>
				keys.some((key) =>
					pending.has(
						engine.foldName(engine.madeName(pendingNameOf(table, key, what))),
					),
				),
			)
			.map(({ name }) => name),
	);
}

/**
 * The columns of the keys afora added to an entity (`afora.addedKeys`) that its
 * table in the database lacks, for `app.migrate` to report in `check`, where
 * rows cannot be read without them. None when there is no such table, or when
 * another column is missing too: that one stays an error of the read.
 */
export async function missingColumnsOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
): Promise<{ readonly table: string; readonly columns: readonly string[] }> {
	const table = tableOf(settings, context);
	const engine = dialectOfTable(table);
	const name = getTableName(table);
	const existing = await shielded(context.name, "migrate", () =>
		engine.existingColumns(db, name, schemaOf(table)),
	);
	const found = new Set(existing.map((each) => engine.foldName(each)));
	const kept = new Set(
		keptOfTable(settings, context, table).map(({ property }) => property),
	);
	const added =
		(context.entity as { [ADDED_KEYS]?: readonly string[] })[ADDED_KEYS] ?? [];
	const lacking =
		found.size === 0
			? []
			: Object.entries(columnsOf(table))
					.filter(([key]) => !kept.has(key))
					.map(([key, column]) => ({
						key,
						name: columnNameOf(column, settings.dialect),
					}))
					.filter(
						({ name }) => !found.has(engine.foldName(engine.storedName(name))),
					);
	const columns = lacking.every(({ key }) => added.includes(key))
		? lacking.map(({ name }) => name)
		: [];
	return { table: name, columns };
}

/** The columns of a Drizzle table, by key. */
const columnsOf = (table: DrizzleTable): Record<string, Column> =>
	getTableColumns(table) as Record<string, Column>;

/** The code of a driver error, once `shielded` gave it. */
const codeOf = (error: unknown): unknown =>
	(error as { readonly details?: { readonly code?: unknown } }).details?.code;

/** Whether the database has `table`, in its schema or, without one, in the current one. */
async function exists(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	table: DrizzleTable,
): Promise<boolean> {
	const columns = await dialectOfTable(table).existingColumns(
		db,
		getTableName(table),
		schemaOf(table),
	);
	return columns.length > 0;
}

/** The tables a set of tables needs created, and what they point to that nobody creates. */
interface Lacking {
	readonly tables: readonly DrizzleTable[];
	/** Why a foreign key cannot hold yet: its table is missing and not one of the provider. */
	readonly outside: readonly string[];
}

/**
 * Those of `roots` the database lacks, and the tables of the provider their
 * foreign keys point to, when it lacks them too. `written` has the names of
 * the tables already in the file of this run.
 */
async function lackingOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	roots: readonly DrizzleTable[],
	written: ReadonlySet<string>,
): Promise<Lacking> {
	const provided = new Set<DrizzleTable>(Object.values(settings.tables));
	const tables: DrizzleTable[] = [];
	const outside: string[] = [];
	const seen = new Set<string>();
	const queue = [...roots];
	for (const table of queue) {
		const engine = dialectOfTable(table);
		const label = labelOf(table);
		if (seen.has(label) || written.has(label)) continue;
		seen.add(label);
		if (await exists(db, table)) continue;
		const elsewhere =
			schemaOf(table) === undefined
				? await engine.schemaElsewhere(db, getTableName(table))
				: undefined;
		// An empty table in the current schema would hide the one in use.
		if (elsewhere !== undefined)
			invalid(
				`The table "${label}" is in the schema "${elsewhere}", found through the search_path, and migrate works on the current schema only: make "${elsewhere}" the first of the search_path, or migrate the table with drizzle-kit.`,
			);
		tables.push(table);
		for (const target of referencedTablesOf(table)) {
			if (provided.has(target)) queue.push(target);
			else if (
				!(await exists(db, target)) &&
				// A foreign key finds a table through the search_path too.
				(schemaOf(target) !== undefined ||
					(await engine.schemaElsewhere(db, getTableName(target))) ===
						undefined)
			)
				outside.push(
					`The table "${label}" has a foreign key to "${labelOf(target)}", which does not exist and is not one of the tables of the provider: create it first, or add it to tables.`,
				);
		}
	}
	return { tables, outside };
}

/**
 * The statements that add the foreign keys the tables of `roots`, and those of
 * the provider they point to, declare and the database lacks: what a run that
 * stopped between a table and its keys leaves, where DDL commits by itself.
 */
async function missingForeignKeys(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	roots: readonly DrizzleTable[],
): Promise<string[]> {
	const provided = new Set<DrizzleTable>(Object.values(settings.tables));
	const statements: string[] = [];
	const seen = new Set<string>();
	const queue = [...roots];
	for (const table of queue) {
		const engine = dialectOfTable(table);
		const label = labelOf(table);
		if (!engine.existingForeignKeys || seen.has(label)) continue;
		seen.add(label);
		if (!(await exists(db, table))) continue;
		const has = await engine.existingForeignKeys(db, getTableName(table));
		const signature = (columns: readonly string[], target: string) =>
			engine.foldName([target, ...columns].join("\0"));
		const there = new Set(
			has.map(({ columns, target }) => signature(columns, target)),
		);
		for (const key of foreignKeysOf(table, db.dialect as DdlDialect)) {
			if (provided.has(key.target)) queue.push(key.target);
			if (
				!there.has(signature(key.columns, getTableName(key.target))) &&
				(await exists(db, key.target))
			)
				statements.push(key.statement);
		}
	}
	return statements;
}

/**
 * Runs `statements`, in one transaction where DDL has one. A driver error
 * names the statement that failed: DDL binds no parameters, so it holds no
 * value of a row. Where each statement commits by itself, it also gives those
 * that ran (`applied`), which stay: the next run goes on from them.
 */
async function apply(
	source: string,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	statements: readonly string[],
	engine: SqlDialect,
	done: string[],
): Promise<void> {
	let current: string | undefined;
	try {
		await engine.applyDdl(db, statements, (statement) => {
			if (current !== undefined) done.push(current);
			current = statement;
		});
		if (current !== undefined) done.push(current);
	} catch (error) {
		throw driverFailure(error, source, "migrate", {
			...(current === undefined ? {} : { statement: current }),
			...(engine.transactionalDdl || done.length === 0
				? {}
				: { applied: [...done] }),
		});
	}
}

/** The table of the journal: fixed, created by the provider, never migrated. */
const JOURNAL_TABLE = "afora_migrations";

/** The columns of the journal, by key of an entry. */
const JOURNAL_COLUMNS = {
	entity: snakeCaseOf("entity"),
	checksum: snakeCaseOf("checksum"),
	plan: snakeCaseOf("plan"),
	appliedAt: snakeCaseOf("appliedAt"),
	position: snakeCaseOf("position"),
} as const;

/**
 * The journal of the plans applied on `db`, in a table of its own
 * (`afora_migrations`) created with `CREATE TABLE IF NOT EXISTS` on first
 * use, the same on SQLite and Postgres: an entry is one row, keyed by entity
 * and checksum, with the plan as JSON text and its position among the plans
 * of its entity (the highest is the last applied). Its shape is fixed, as it
 * cannot migrate itself through the plans it records.
 *
 * `lacks` says whether the database lacks a table `context` reads, with
 * `createTables`, or a column or an index of folded text: `migrate` is then to
 * be called for a plan that is recorded, only to create them.
 */
function journalOf(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	turn: Turn,
	lacks?: (entity: string, context: RepositoryContext) => Promise<boolean>,
): MigrationJournal {
	const engine = dialectOfDb(db);
	const column = (key: keyof typeof JOURNAL_COLUMNS) =>
		sql.raw(engine.quote(JOURNAL_COLUMNS[key]));
	const run = (query: ReturnType<typeof sql>) =>
		shielded(JOURNAL_TABLE, "journal", async () => engine.run(db, query));
	const rows = async (query: ReturnType<typeof sql>, name: string) =>
		rowsOf(
			await shielded(JOURNAL_TABLE, "journal", async () =>
				engine.read(db, query),
			),
			[name],
		);
	/** The journals there are by now, by their qualified name. */
	const ready = new Map<string, Promise<unknown>>();
	/**
	 * The journal of the current schema, created when it has none. A name alone
	 * would find that of another schema of the `search_path`, which a provider
	 * may change between two runs (one schema per tenant).
	 */
	const journal = async (): Promise<string> => {
		const { quote } = engine;
		const [current] =
			engine.currentSchema === undefined
				? []
				: await rows(sql`SELECT ${engine.currentSchema} AS name`, "name");
		const table =
			current?.name == null
				? quote(JOURNAL_TABLE)
				: `${quote(String(current.name))}.${quote(JOURNAL_TABLE)}`;
		await ensure(table);
		return table;
	};
	const ensure = (table: string): Promise<unknown> => {
		const there = ready.get(table);
		if (there !== undefined) return there;
		const create = () =>
			run(
				sql.raw(
					`CREATE TABLE IF NOT EXISTS ${table} (${Object.entries(
						JOURNAL_COLUMNS,
					)
						.map(
							([key, name]) =>
								`${engine.quote(name)} ${engine.journal?.type(key) ?? (key === "position" ? "integer" : "text")} NOT NULL`,
						)
						.join(
							", ",
						)}, PRIMARY KEY (${engine.quote(JOURNAL_COLUMNS.entity)}, ${engine.quote(JOURNAL_COLUMNS.checksum)}))`,
				),
			);
		const created = create()
			.catch((error: unknown) => {
				// Two processes on a new Postgres database: IF NOT EXISTS does not
				// keep the second from failing, and the table is there by now.
				if (codeOf(error) !== "23505") throw error;
				return create();
			})
			.catch((error: unknown) => {
				ready.delete(table);
				throw error;
			});
		ready.set(table, created);
		return created;
	};
	/** The checksum of the last plan recorded for `entity`. */
	const latestOf = async (table: string, entity: string): Promise<unknown> => {
		const found = await rows(
			sql`SELECT ${column("checksum")} AS checksum FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entity} ORDER BY ${column("position")} DESC LIMIT 1`,
			"checksum",
		);
		return (found[0] as { checksum?: unknown } | undefined)?.checksum;
	};
	/**
	 * Runs `work` on the journal, in a turn. A journal made before may be gone,
	 * with the transaction it was made in: when `work` fails, it is made again.
	 */
	const using = <Result>(work: (table: string) => Promise<Result>) =>
		turn("share", async () => {
			await engine.assertSession?.(db);
			const known = ready.size > 0;
			try {
				return await work(await journal());
			} catch (error) {
				ready.clear();
				if (!known) throw error;
				return work(await journal());
			}
		});
	const applied = async (
		entity: string,
		checksum: string,
		context?: RepositoryContext,
	) => {
		const last = await using((table) => latestOf(table, entity));
		if (last !== checksum) return false;
		return (
			context === undefined ||
			!(await turn("share", async () => lacks?.(entity, context)))
		);
	};
	const record = (entry: MigrationJournalEntry) =>
		using(async (table) => {
			if ((await latestOf(table, entry.entity)) === entry.checksum) return;
			// The last of its entity, also when it was recorded before another.
			const { journal } = engine;
			if (journal) {
				await shielded(JOURNAL_TABLE, "journal", () =>
					journal.record(db, table, Object.values(JOURNAL_COLUMNS), [
						entry.entity,
						entry.checksum,
						JSON.stringify(entry.plan),
						entry.appliedAt,
					]),
				);
				return;
			}
			await run(
				sql`INSERT INTO ${sql.raw(table)} (${column("entity")}, ${column("checksum")}, ${column("plan")}, ${column("appliedAt")}, ${column("position")}) VALUES (${entry.entity}, ${entry.checksum}, ${JSON.stringify(entry.plan)}, ${entry.appliedAt}, (SELECT COALESCE(MAX(${column("position")}), 0) + 1 FROM ${sql.raw(table)} WHERE ${column("entity")} = ${entry.entity})) ON CONFLICT (${column("entity")}, ${column("checksum")}) DO UPDATE SET ${column("plan")} = excluded.${column("plan")}, ${column("appliedAt")} = excluded.${column("appliedAt")}, ${column("position")} = excluded.${column("position")}`,
			);
		});
	return Object.freeze({ applied, record });
}

/**
 * The keys of `entity` the lock records: those of its blueprint, without the
 * ones `entityOf` adds (its identity, `versioned`, `expires: { after }`).
 */
function lockedKeysOf(entity: object): ReadonlySet<string> | undefined {
	const { blueprint, [EntitySettings]: settings } = entity as {
		readonly blueprint?: { readonly properties?: object };
		readonly [EntitySettings]?: {
			readonly versioned?: boolean;
			readonly expires?: object;
		};
	};
	if (blueprint?.properties === undefined) return undefined;
	const keys = new Set(Object.keys(blueprint.properties));
	for (const key of ENTITY_IDENTITY_KEYS) keys.delete(key);
	if (settings?.versioned === true) keys.delete("version");
	if (settings?.expires !== undefined && "after" in settings.expires)
		keys.delete("expiresAt");
	return keys;
}

/** drizzle-kit splits the statements of a migration file at this text. */
const SEPARATOR = "--> statement-breakpoint";
const BREAKPOINT = `\n${SEPARATOR}\n`;

/**
 * The tables `context` reads: its own, those of the previous names of its
 * entity, and that of the counters when it has sequences.
 */
function tablesRead(
	settings: Settings,
	context: RepositoryContext,
): DrizzleTable[] {
	const previous =
		(
			context.entity as {
				readonly [EntitySettings]?: {
					readonly previousNames?: readonly string[];
				};
			}
		)[EntitySettings]?.previousNames ?? [];
	const table = tableOf(settings, context);
	const counters =
		settings.tables[SEQUENCES_TABLE] ??
		drizzleSequencesTable(dialectOfTable(table).name);
	return [
		table,
		...previous
			.map(
				(name) => settings.tables[`${name}Repository`] ?? settings.tables[name],
			)
			.filter((table) => table !== undefined),
		...(context.sequences === undefined ? [] : [counters]),
	];
}

/** The columns of folded text and of words of the table of `context`. */
const keptOfTable = (
	settings: Settings,
	context: RepositoryContext,
	table: DrizzleTable,
) => {
	const columns = columnsOf(table);
	return keptColumnsOf(
		table,
		columns,
		foldedColumnsOf(table, context.entity, columns, settings),
	);
};

/** Throws when a column in the place of one of `kept`, those of a table of `drizzleTableOf`, is not made to keep a text. */
async function assertKeepsText(
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
	table: DrizzleTable,
	kept: readonly KeptColumn[],
	existing: ReadonlySet<string>,
	copies: CopyChanges,
): Promise<void> {
	if (kept.length === 0) return;
	const engine = dialectOfTable(table);
	const name = getTableName(table);
	const texts = new Map(await engine.textColumns(db, name));
	// A copy a plan renames is looked at under the name it takes.
	for (const [from, to] of copies.columns) {
		const nullable = texts.get(engine.foldName(from));
		if (to !== undefined && nullable !== undefined)
			texts.set(engine.foldName(to), nullable);
	}
	for (const { column, key, what } of kept) {
		const own = columnNameOf(column, db.dialect as DdlDialect);
		const stored = engine.foldName(own);
		if (!existing.has(stored) || texts.get(stored) === true) continue;
		throw new InvalidRepositoryDeclaration({
			source: context.name,
			details: {
				reason: `The table "${name}" has a column "${own}" that is no text that may be null, where the ${what} of "${key}" would be kept: rename it with a migration of your own.`,
			},
		});
	}
}

/** What `foldedStatementsOf` gives, in the order it is run. */
interface FoldedStatements {
	/** What goes before the changes of the plan. */
	readonly before: string[];
	readonly columns: string[];
	/** What takes as long as the table is big. */
	readonly indexes: string[];
}

/**
 * The DDL of the columns of folded text and of words the table of `context`
 * lacks, and of the indexes `drizzleTableOf` gave them, with the search of the
 * words in the place of one over other keys. What is no longer declared goes:
 * the search first, as SQLite drops no column a trigger reads, and the index of
 * the rows still to be filled, without which a column that is declared again
 * holds what nobody kept, so it is emptied for the fill. No plan has them, since the text of
 * a repository is not in the lock of its entity; none for a table that does
 * not exist.
 */
async function foldedStatementsOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
	/** What a plan does first to the copies of the keys it renames. */
	copies: CopyChanges = { columns: new Map(), indexes: new Map() },
): Promise<FoldedStatements> {
	const table = tableOf(settings, context);
	const kept = keptOfTable(settings, context, table);
	const engine = dialectOfTable(table);
	const { quote, foldName } = engine;
	const name = getTableName(table);
	const none = { before: [], columns: [], indexes: [] };
	const encrypted = [
		...((
			context.entity as {
				readonly [EntitySettings]?: {
					readonly encryption?: { readonly keys: ReadonlySet<string> };
				};
			}
		)[EntitySettings]?.encryption?.keys ?? []),
	];
	const derives = textOfTable.has(table);
	if (kept.length === 0 && !derives && encrypted.length === 0) return none;
	const existing = new Set(
		renamedIn(
			await engine.existingColumns(db, name),
			copies.columns,
			foldName,
		).map((each) => foldName(each)),
	);
	if (existing.size === 0) return none;
	const { dialect } = settings;
	// Whether a key was searched before it was encrypted, which may have been the
	// last of the table: what found its words goes with it. The index of the rows
	// to fill stays: it tells `copiesInClear` that the column is no other's.
	const left = copyColumnsOf(
		{ entity: context.entity, columns: columnsOf(table) },
		encrypted,
		dialect,
	).filter(({ name: column }) => existing.has(foldName(column)));
	const made =
		left.length === 0
			? new Set<string>()
			: await madeColumnsOf(db, name, left, engine);
	const tells = new Set(
		left
			.filter((column) => made.has(column.name))
			.flatMap(({ keys, what }) =>
				keys.map((key) =>
					foldName(engine.madeName(pendingNameOf(name, key, what))),
				),
			),
	);
	const derived = derives || made.size > 0;
	if (derives)
		await assertKeepsText(db, context, table, kept, existing, copies);
	const columns = kept
		.filter(
			({ column }) => !existing.has(foldName(columnNameOf(column, dialect))),
		)
		.map(
			({ column }) =>
				`ALTER TABLE ${quote(name)} ADD COLUMN ${quote(columnNameOf(column, dialect))} ${engine.addedTextType(column)};`,
		);
	// The generated columns of the rows to fill, after the text they look at.
	const markers = textOfTable.get(table)?.pending;
	for (const [key, folded] of textOfTable.get(table)?.columns ?? []) {
		const marker = engine.madeName(`${folded}_pending`);
		const source = columnsOf(table)[key];
		if (!markers?.has(marker) || !source || existing.has(foldName(marker)))
			continue;
		columns.push(
			`ALTER TABLE ${quote(name)} ADD COLUMN ${quote(marker)} ${engine.pendingDefinition?.(columnNameOf(source, dialect), folded)};`,
		);
	}
	const taken = renamedIn(
		(await engine.existingIndexes(db, name)).map((index) => index.name),
		copies.indexes,
		foldName,
	);
	const has = new Set(taken.map((index) => foldName(index)));
	const indexes = new Set(
		[...(textOfTable.get(table)?.indexes ?? [])].filter(
			(index) => !has.has(foldName(index)),
		),
	);
	// Those of every entity over the same table.
	const same = Object.values(settings.tables).filter(
		(each) => getTableName(each) === name,
	);
	const declared = new Set(
		[table, ...same].flatMap((each) => [
			...[...(textOfTable.get(each)?.indexes ?? [])].map((index) =>
				foldName(index),
			),
			...(searchOfTable.has(each)
				? [(searchOfTable.get(each) as { name: string }).name]
				: []),
		]),
	);
	const searches = derived
		? await engine.searchesOf(db, table, taken, declared)
		: { lacking: false, stale: [] };
	const idle = derived
		? taken.filter(
				(index) =>
					isPendingWords(index, name) &&
					!declared.has(foldName(index)) &&
					!tells.has(foldName(index)),
			)
		: [];
	const old = derived
		? kept.filter(
				({ key, column, what }) =>
					what === "text to search" &&
					existing.has(foldName(columnNameOf(column, dialect))) &&
					!has.has(
						foldName(engine.madeName(pendingNameOf(name, key, "words"))),
					),
			)
		: [];
	return {
		before: engine.searchIsIndex ? [] : searches.stale.flatMap(dropSearchOf),
		columns,
		indexes: [
			...[...(engine.searchIsIndex ? searches.stale : []), ...idle].map(
				(index) => engine.dropIndex(engine.quote(index), quote(name)),
			),
			...old.map(({ column }) => {
				const kept = quote(columnNameOf(column, dialect));
				return `UPDATE ${quote(name)} SET ${kept} = NULL WHERE ${kept} IS NOT NULL;`;
			}),
			...indexStatementsOf(table, indexes, dialect),
			...(searches.lacking
				? searchStatementsOf(table, columnsOf(table), dialect)
				: []),
		],
	};
}

/**
 * What a provider with `migrations` has: its `migrate` and, with `"apply"`,
 * its `journal`. A file is applied later by drizzle-kit, which keeps its own
 * history. Both work in a `turn`, on a database that has a single connection.
 */
export function evolutionOf(
	settings: Settings,
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
	createTables: boolean,
	turn: Turn = (_, work) => work(),
): {
	readonly migrate: (
		context: RepositoryContext,
		plan: MigrationPlan,
		related?: readonly Related[],
	) => Promise<MigrationResult>;
	readonly journal?: MigrationJournal;
} {
	/** The entities whose recorded plan comes again for what is missing alone. */
	const recorded = new Set<string>();
	const bring = migrateOf(settings, migrations, createTables, recorded);
	const lock = dialectOfDb(db).migrationLock;
	const migrate = (
		...given: Parameters<ReturnType<typeof migrateOf>> extends [
			unknown,
			...infer Given,
		]
			? Given
			: never
	) =>
		turn("alone", () =>
			lock ? lock(db, (held) => bring(held, ...given)) : bring(db, ...given),
		);
	if (migrations !== "apply") return { migrate };
	const lacks = async (entity: string, context: RepositoryContext) => {
		recorded.delete(entity);
		const lacking = await shielded(context.name, "migrate", async () => {
			if (createTables) {
				const roots = tablesRead(settings, context);
				const { tables } = await lackingOf(settings, db, roots, new Set());
				if (tables.length > 0) return true;
				if ((await missingForeignKeys(settings, db, roots)).length > 0)
					return true;
			}
			const folded = await foldedStatementsOf(settings, db, context);
			return [folded.before, folded.columns, folded.indexes].some(
				(each) => each.length > 0,
			);
		});
		if (lacking) recorded.add(entity);
		return lacking;
	};
	return { migrate, journal: journalOf(db, turn, lacks) };
}

/**
 * The `migrate` of a provider with `migrations`: the DDL of the plan, run on
 * `db` (`"apply"`) or written to `file`, which gives `{ deferred: true }` so
 * `app.migrate` leaves the backfill for after the file is applied.
 *
 * One `app.migrate` calls `migrate` once per entity, so the file gathers the
 * plans of distinct entities, and a plan for an entity the run has seen
 * already is the next run: it starts the file over instead of adding to it.
 *
 * With `createTables`, the tables `context` reads that the database lacks are
 * created first, with those their foreign keys point to, and with the unique
 * keys of their entities (`related`, for those of the others) that their Drizzle
 * tables do not declare. A table created has the shape the plan leads to, so
 * nothing of the plan is left to do on it.
 * Nothing of it is done either on the table of an entity in `recorded`, whose
 * plan the journal has: it is there for the tables that are missing.
 */
function migrateOf(
	settings: Settings,
	migrations: NonNullable<DrizzleProviderOptions["migrations"]>,
	createTables: boolean,
	recorded: Set<string>,
): (
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	db: any,
	context: RepositoryContext,
	plan: MigrationPlan,
	related?: readonly Related[],
) => Promise<MigrationResult> {
	let run = new Set<string>();
	/** The tables created in this run, on the database or in the file. */
	let fresh = new Set<string>();
	/** The names of the indexes written to the file in this run. */
	let indexed = new Set<string>();
	let written = false;

	/** The DDL that creates `tables`, and the names of their indexes. */
	const creating = async (
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		tables: readonly DrizzleTable[],
		repositories: readonly Related[],
		engine: SqlDialect,
	): Promise<{ statements: string[]; names: string[] }> => {
		const dialect = db.dialect as DdlDialect;
		const declared = tables.map((table) => declaredIndexesOf(table, dialect));
		const names = declared.flat().map((index) => index.name);
		if (tables.length === 0) return { statements: [], names };
		/** The unique keys of the entities, written in their table or after all. */
		const inline = new Map<DrizzleTable, MoreUnique[]>();
		const after: string[] = [];
		const taken = await engine.namesTaken(db);
		for (const [position, table] of tables.entries()) {
			const uniques = uniqueKeysOf({
				table: getTableName(table),
				engine,
				indexes: declared[position] ?? [],
				taken: new Set([...taken, ...indexed, ...names]),
			});
			const columns = columnNamesOf(columnsOf(table), dialect, engine);
			for (const { entity, name, unique, scope } of repositories) {
				const own =
					settings.tables[name] ?? settings.tables[entityNameOf(entity)];
				if (own !== table) continue;
				// Its own migrate refuses a table with no column for the scope.
				if (scope !== undefined && !columns.has(scope.key)) continue;
				for (const key of unique) {
					if (key === "id" || !columns.has(key)) continue;
					const on = uniqueColumnsOf(key, scope?.key, columns);
					const added = uniques.add(on);
					if (added.length === 0) continue;
					if (!engine.inlineIndexes) after.push(...added);
					else
						inline.set(table, [
							...(inline.get(table) ?? []),
							{ name: uniques.created.at(-1) as string, columns: on },
						]);
				}
			}
			names.push(...uniques.created);
		}
		const statements = createStatementsOf(tables, dialect, inline);
		return { statements: [...statements, ...after], names };
	};

	/** Runs the DDL of the tables missing among `roots` on `db`. */
	const create = async (
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		done: string[],
		source: string,
		roots: readonly DrizzleTable[],
		repositories: readonly Related[],
	) => {
		const lacking = () =>
			shielded(source, "migrate", () =>
				lackingOf(settings, db, roots, new Set()),
			);
		let { tables, outside } = await lacking();
		while (tables.length > 0) {
			if (outside[0] !== undefined) invalid(outside[0]);
			const engine = dialectOfTable(tables[0] as DrizzleTable);
			const { statements } = await shielded(source, "migrate", () =>
				creating(db, tables, repositories, engine),
			);
			try {
				await apply(source, db, statements, engine, done);
				for (const table of tables) fresh.add(labelOf(table));
				return;
			} catch (error) {
				// Another process may have created some of them meanwhile: go on
				// with the rest, unless as many are missing as before.
				const left = await lacking();
				if (left.tables.length >= tables.length) throw error;
				({ tables, outside } = left);
			}
		}
	};

	const migrate = async (
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		context: RepositoryContext,
		plan: MigrationPlan,
		related: readonly Related[] = [],
		/** The statements of this call that ran, those before it tried again too. */
		done: string[] = [],
	): Promise<MigrationResult> => {
		if (run.has(plan.entity)) {
			run = new Set();
			fresh = new Set();
			indexed = new Set();
			written = false;
		}
		run.add(plan.entity);
		const applied = recorded.delete(plan.entity);
		const table = tableOf(settings, context);
		const kept = new Set(
			keptOfTable(settings, context, table).map(({ property }) => property),
		);
		// Those of folded text and of words are of no key, so no change of the plan has them.
		for (const marker of textOfTable.get(table)?.pending ?? [])
			kept.add(marker);
		const columns = Object.fromEntries(
			Object.entries(columnsOf(table)).filter(([key]) => !kept.has(key)),
		);
		const engine = dialectOfTable(table);
		const name = getTableName(table);
		const label = labelOf(table);
		const read = () =>
			shielded(context.name, "migrate", () => engine.existingColumns(db, name));
		let existing = await read();
		const schema = (context as { readonly schema?: unknown }).schema;
		const dialect = db.dialect as DdlDialect;
		const fields = lockedKeysOf(context.entity);
		const copyOf = (key: string, what: (typeof KEPT)[number] = "folded") => {
			const property = (what === "folded" ? textOfTable : searchOfTable)
				.get(table)
				?.columns.get(key);
			const column =
				property === undefined ? undefined : columnsOf(table)[property];
			return column === undefined
				? undefined
				: {
						column: columnNameOf(column, dialect),
						index: engine.madeName(pendingNameOf(name, key, what)),
					};
		};
		const against = (
			has: readonly string[],
			indexes: readonly TableIndex[],
			taken: readonly string[],
			types?: ReadonlyMap<string, string>,
		) =>
			migrationOf({
				table: name,
				engine,
				dialect,
				indexes,
				taken: new Set([...taken, ...indexed]),
				unique: context.unique,
				...(fields === undefined ? {} : { fields }),
				addedKeys: (context.entity as { [ADDED_KEYS]?: readonly string[] })[
					ADDED_KEYS
				],
				file: migrations !== "apply",
				columns,
				existing: has,
				...(types === undefined ? {} : { types }),
				copyOf,
				plan,
				...(context.scope === undefined ? {} : { scope: context.scope.key }),
				...(schema === undefined
					? {}
					: {
							schemaVersion: {
								column: versionPropertyOf(
									columns,
									settings.schemaVersionColumn,
								),
								name: settings.schemaVersionColumn,
							},
						}),
			});
		const statements: string[] = [];
		const notes: string[] = [];
		const undone: string[] = [];
		if (createTables) {
			if (existing.length === 0) {
				// What the repository would refuse later is refused before the
				// table is created: its scope, and a column the entity needs.
				mappingOf(settings, context);
				against([...columnNamesOf(columns, dialect, engine).values()], [], []);
			}
			const roots = tablesRead(settings, context);
			const repositories = [context, ...related];
			if (migrations === "apply") {
				await create(db, done, context.name, roots, repositories);
				const keys = await shielded(context.name, "migrate", () =>
					missingForeignKeys(settings, db, roots),
				);
				if (keys.length > 0) await apply(context.name, db, keys, engine, done);
				if (existing.length === 0) existing = await read();
			} else {
				const { tables, outside } = await shielded(
					context.name,
					"migrate",
					() => lackingOf(settings, db, roots, fresh),
				);
				notes.push(...outside);
				const made = await shielded(context.name, "migrate", () =>
					creating(db, tables, repositories, engine),
				);
				statements.push(...made.statements);
				for (const each of made.names) indexed.add(each);
				for (const each of tables) fresh.add(labelOf(each));
			}
		}
		if (existing.length === 0 && !fresh.has(label)) {
			const own = schemaOf(table);
			if (own !== undefined)
				invalid(
					`The table "${name}" of ${plan.entity} is declared in the schema "${own}", and migrate works on the current schema only: migrate it with drizzle-kit, or a migration of your own.`,
				);
			invalid(
				`The table "${name}" of ${plan.entity} does not exist: create it first (drizzle-kit, or a migration of your own), or give the provider createTables: true.`,
			);
		}
		// The counters of its sequences, when the database has no table for them;
		// createTables made it with the others.
		if (
			!createTables &&
			context.sequences !== undefined &&
			(
				await shielded(context.name, "migrate", () =>
					engine.existingColumns(db, SEQUENCES_TABLE),
				)
			).length === 0
		)
			statements.push(sequencesDdlOf(engine));
		let copies: CopyChanges | undefined;
		if (!applied && !fresh.has(label)) {
			const changes = await shielded(context.name, "migrate", async () =>
				against(
					existing,
					await engine.existingIndexes(db, name),
					await engine.namesTaken(db),
					await engine.columnTypes?.(db, name),
				),
			);
			copies = changes.copies;
			statements.push(...changes.statements);
			notes.push(...changes.notes);
			undone.push(...changes.undone);
			for (const each of changes.created) indexed.add(each);
		}
		// The indexes over the folded text, which take as long as the table is big.
		const slow: string[] = [];
		if (!fresh.has(label)) {
			const folded = await shielded(context.name, "migrate", () =>
				foldedStatementsOf(settings, db, context, copies),
			);
			statements.unshift(...folded.before);
			statements.push(...folded.columns);
			slow.push(...folded.indexes);
		}
		const result = (deferred: boolean): MigrationResult =>
			deferred || undone.length > 0
				? {
						...(deferred ? { deferred: true } : {}),
						...(undone.length > 0 ? { notes: undone } : {}),
					}
				: undefined;
		if (migrations === "apply") {
			// Apart: a new column locks its table, for reads too, until its
			// transaction ends. A run stopped between the two brings the indexes
			// the next time, as the database lacks them.
			try {
				for (const each of [statements, slow])
					if (each.length > 0)
						await apply(context.name, db, each, engine, done);
			} catch (error) {
				// Another process may have added some of the columns meanwhile: go
				// on with what is still lacking, unless the table has no more now.
				if ((await read()).length <= existing.length) throw error;
				if (applied) recorded.add(plan.entity);
				return migrate(db, context, plan, related, done);
			}
			return result(false);
		}
		statements.push(...slow);
		if (statements.length === 0) {
			// Its table is in the file already, for the foreign key of another.
			if (existing.length === 0) return result(true);
			// Nothing to write: the table is up to date, the backfill can run.
			return result(false);
		}
		if (statements.some((statement) => statement.includes(SEPARATOR)))
			invalid(
				`A name or a default of ${plan.entity} has the text "${SEPARATOR}", where drizzle-kit splits a file.`,
			);
		const comments = notes.map(
			(note) => `-- ${`${plan.entity}: ${note}`.replace(/[\r\n]+/g, " ")}\n`,
		);
		const text = `${comments.join("")}${statements.join(BREAKPOINT)}`;
		const { appendFile, mkdir, writeFile } = await import("node:fs/promises");
		const { dirname } = await import("node:path");
		await mkdir(dirname(migrations.file), { recursive: true });
		if (written)
			await appendFile(migrations.file, `${BREAKPOINT.trimStart()}${text}\n`);
		else await writeFile(migrations.file, `${text}\n`);
		written = true;
		return result(true);
	};
	return migrate;
}
