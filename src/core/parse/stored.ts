/** A class that makes records. */
export type RecordMaker = { readonly prototype: object };

/** Whether what `Class` makes is an instance of `Base`, whatever its `Symbol.hasInstance`. */
export function makes(Class: RecordMaker, Base: RecordMaker): boolean {
	return (
		Class.prototype === Base.prototype ||
		Object.prototype.isPrototypeOf.call(Base.prototype, Class.prototype)
	);
}

/** The class being read: its records come from what a store holds meanwhile. */
let stored: RecordMaker | undefined;

/**
 * `Class.safeParse(value)` for the `value` a store holds: the record it gives,
 * and those its parse builds from that value, at any depth, derive no key, so
 * a row without one fails as it would without `derive`. A record of another
 * class that the constructor of the class builds derives its own, as it always
 * does; one of the same class does not, since the two cannot be told apart.
 */
export function safeParseStored<Result>(
	Class: RecordMaker & { safeParse(value: never): Result },
	value: unknown,
): Result {
	const outer = stored;
	stored = Class;
	try {
		return Class.safeParse(value as never);
	} finally {
		stored = outer;
	}
}

/** Whether `record`, about to be parsed, is of the class being read from a store. */
export function isStored(record: object): boolean {
	return (
		stored !== undefined &&
		makes(record.constructor as unknown as RecordMaker, stored)
	);
}
