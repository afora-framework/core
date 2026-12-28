/** The languages a localized field was declared with. */
export interface LocalizedInfo {
	/** The language every value has. */
	readonly default: string;
	/** The other languages, each of which a value may leave out. */
	readonly others: readonly string[];
	/** The languages each one declared to be read in when it has no value. */
	readonly fallback: Readonly<Record<string, readonly string[]>>;
}
