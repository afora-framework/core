/** The languages a localized field was declared with. */
export interface LocalizedInfo {
	/** The language every value has. */
	readonly default: string;
	/** The other languages, each of which a value may leave out. */
	readonly others: readonly string[];
	/** The languages each one declared to be read in when it has no value. */
	readonly fallback: Readonly<Record<string, readonly string[]>>;
}

/** Marks the property of the default language of a localized field. */
declare const Localized: unique symbol;

/**
 * Tells a localized field from any other nested blueprint by its type, for
 * the input of `update`, which takes some of its languages, and the keys of a
 * query that read one of them.
 */
export interface LocalizedDefault {
	readonly [Localized]: true;
}
