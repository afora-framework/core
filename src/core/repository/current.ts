import type { IdValue } from "../entity/types/id.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import type { Exception } from "../exception/exception";
import { RepositoryConcurrencyConflict } from "./exceptions";

/**
 * The entity of each conflict a caller may be shown. Kept beside the
 * exception, not in its `details`, so that no log or trace writes it.
 */
const currents = new WeakMap<Exception, object>();

/**
 * In the options of `restore`, set only by the standard restore use case: its
 * version is compared by the repository, which reads the deleted entity.
 */
export const ShowsCurrent: unique symbol = Symbol("afora.showsCurrent");

/**
 * Throws the `RepositoryConcurrencyConflict` of `source` when `entity` is not
 * at the version `expected`; nothing when `expected` is `undefined`. With
 * `show`, which only the version step of a standard use case passes, after
 * the entity was read and allowed to the caller, the conflict keeps the
 * entity for the problem an output gives.
 */
export function assertVersion(
	source: string,
	entity: object,
	expected: number | undefined,
	show = false,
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
	if (show) currents.set(conflict, entity);
	throw conflict;
}

/**
 * The entity as stored when `raised`, the exception first raised under the
 * name of `error`, was thrown by the version step of a standard use case,
 * and only when `error` crossed no other use case on its way up: the use
 * case that compared the version is then the one the operation invoked. A
 * conflict a dependency raised, or one a use case written by hand raised, has
 * none.
 */
export function currentOf(
	error: Exception,
	raised: Exception,
): object | undefined {
	const current = currents.get(raised);
	if (current === undefined) return undefined;
	const crossed = error.trace.filter(
		(frame) => frame.layer === ExceptionLayers.UseCase,
	).length;
	return crossed === 1 ? current : undefined;
}
