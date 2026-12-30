/** The `scope` a table was derived with by `drizzleTableOf`, by table. */
export const scopeOfTable = new WeakMap<object, string>();

/** What a table derived with `text` keeps of it. */
interface TextOfTable {
	/** The key of the column of the folded text of each key. */
	readonly columns: ReadonlyMap<string, string>;
	/**
	 * The keys of the generated columns that mark the rows to fill, on a
	 * database with no partial index: never read nor written.
	 */
	readonly pending: ReadonlySet<string>;
	/** The names of the indexes over those columns. */
	readonly indexes: ReadonlySet<string>;
}

/** What each table of `drizzleTableOf` keeps of its text, if only nothing, by table. */
export const textOfTable = new WeakMap<object, TextOfTable>();

/** What a table derived with an index with `search` keeps of it. */
export interface SearchOfTable {
	/** The key of the column of the words of each key. */
	readonly columns: ReadonlyMap<string, string>;
	readonly language?: string;
	/** The name of its index on Postgres, and of its FTS5 table on SQLite. */
	readonly name: string;
}

/** The search a table was derived with by `drizzleTableOf`, by table. */
export const searchOfTable = new WeakMap<object, SearchOfTable>();
