import type { IdValue } from "../entity/types/id.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import type { Exception } from "../exception/exception";
import { RepositoryConcurrencyConflict } from "./exceptions";

/**
 * The entity of each conflict a caller may be shown. Kept beside the
 * exception, not in its `details`, so that no log or trace writes it.
 */
const currents = new WeakMap<
	Exception,
	{ readonly entity: object; readonly useCase: string }
>();

/**
 * In the options of `restore`, set only by the standard restore use case to
 * its name: its version is compared by the repository, which reads the
 * deleted entity.
 */
export const ShowsCurrent: unique symbol = Symbol("afora.showsCurrent");

/**
 * Throws the `RepositoryConcurrencyConflict` of `source` when `entity` is not
 * at the version `expected`; nothing when `expected` is `undefined`. With
 * `shownBy`, the name of the standard use case whose version step compares
 * it, after the entity was read and allowed to the caller, the conflict keeps
 * the entity for the problem an output gives.
 */
export function assertVersion(
	source: string,
	entity: object,
	expected: number | undefined,
	shownBy?: string,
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
	if (shownBy !== undefined)
		currents.set(conflict, { entity, useCase: shownBy });
	throw conflict;
}

/**
 * The entity as stored when `raised`, the exception first raised under the
 * name of `error`, was thrown by the version step of a standard use case,
 * and only when `error` crossed exactly one use case on its way up, that
 * one: the use case the operation invoked is then the one that compared the
 * version. A conflict a dependency raised, also one a use case written by
 * hand caught and threw again, or one a repository call written by hand
 * raised, has none.
 */
export function currentOf(
	error: Exception,
	raised: Exception,
): object | undefined {
	const shown = currents.get(raised);
	if (shown === undefined) return undefined;
	const crossed = error.trace.filter(
		(frame) => frame.layer === ExceptionLayers.UseCase,
	);
	return crossed.length === 1 && crossed[0]?.source === shown.useCase
		? shown.entity
		: undefined;
}
