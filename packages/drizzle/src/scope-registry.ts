/** The `scope` a table was derived with by `drizzleTableOf`, by table. */
export const scopeOfTable = new WeakMap<object, string>();

/** What a table derived with `text` keeps of it. */
interface TextOfTable {
	/** The key of the column of the folded text of each key. */
	readonly columns: ReadonlyMap<string, string>;
	/** The names of the indexes over those columns. */
	readonly indexes: ReadonlySet<string>;
}

/** The `text` a table was derived with by `drizzleTableOf`, by table. */
export const textOfTable = new WeakMap<object, TextOfTable>();
