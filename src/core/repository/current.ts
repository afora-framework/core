import type { IdValue } from "../entity/types/id.interface";
import type { Exception } from "../exception/exception";
import { RepositoryConcurrencyConflict } from "./exceptions";

/** The entity each conflict met. Kept beside the exception, not in its `details`, so that no log or trace writes it. */
const currents = new WeakMap<Exception, object>();

/**
 * Throws the `RepositoryConcurrencyConflict` of `source` when `entity`, read
 * and allowed to the caller, is not at the version `expected`; nothing when
 * `expected` is `undefined`. An output gives the entity with the problem.
 */
export function assertVersion(
	source: string,
	entity: object,
	expected: number | undefined,
): void {
	if (expected === undefined) return;
	const { id, version } = entity as {
		readonly id: IdValue;
		readonly version: number;
	};
	if (version === expected) return;
	const conflict = new RepositoryConcurrencyConflict({
		source,
		details: { id, expected, actual: version },
	});
	currents.set(conflict, entity);
	throw conflict;
}

/** The entity as stored when `error` was raised, if `assertVersion` raised it. */
export function currentOf(error: Exception): object | undefined {
	return currents.get(error);
}
