import type { RepositoryData } from "./types/repository.interface";

/**
 * What `app.migrate` asks of the `update` of a provider of afora, beyond
 * `IRepositoryProvider`: under this key, `capabilities` says the provider
 * honors it, and the options of `update` hold the row that was read. The
 * write then happens only while that row is still the one stored, and is a
 * `RepositoryConcurrencyConflict` otherwise. `Symbol.for`, as
 * `@afora/dynamodb` names it too.
 */
export const ExpectedRow: unique symbol = Symbol.for(
	"afora.repository.expectedRow",
) as never;

/** The row `options` of an `update` expect to be stored, if any. */
export const expectedRowOf = (options: object): RepositoryData | undefined =>
	(options as { readonly [ExpectedRow]?: RepositoryData })[ExpectedRow];

/** Whether two values read from one store are the same, whatever the order of their keys. */
export function sameStored(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null ||
		Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)
	)
		return false;
	if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
	if (a instanceof Map || a instanceof Set)
		return sameStored([...a], [...(b as Iterable<unknown>)]);
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) &&
				sameStored(
					(a as Record<string, unknown>)[key],
					(b as Record<string, unknown>)[key],
				),
		)
	);
}
