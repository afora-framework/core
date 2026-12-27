/**
 * What the steps of a use case ask of the keys of an entity to resolve a
 * `where`. It is given to them, so that they load neither the parser nor the
 * schemas.
 */
export interface KeyReader {
	readonly keys: () => readonly string[];
	/** Whether `key` holds scalars, so that an object given for it can only be an operator. */
	readonly isScalar: (key: string) => boolean;
	/** What an end of a range of `key` has to be, when `value` is not one. */
	readonly boundRefusal: (key: string, value: unknown) => string | undefined;
	/** Whether `value` can be compared with `key` as it is. */
	readonly takes: (key: string, value: unknown) => boolean;
}

/** The reader of each object of methods a use case has of a repository. */
const readers = new WeakMap<object, KeyReader>();

/** Keeps `reader` as that of `bound`, the object of methods a use case has of a repository. */
export function keepKeyReader(bound: object, reader: KeyReader): void {
	readers.set(bound, reader);
}

/** The reader of `dependency`, as `execute` has it: `undefined` for what is no repository. */
export const keyReaderOf = (dependency: unknown): KeyReader | undefined =>
	typeof dependency === "object" && dependency !== null
		? readers.get(dependency)
		: undefined;
