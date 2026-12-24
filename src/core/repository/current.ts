import type { IdValue } from "../entity/types/id.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { RepositoryConcurrencyConflict } from "./exceptions";

/**
 * The entity of each conflict a caller may be shown, with the exception the
 * use case whose version step raised it passed it up as. Kept beside the
 * exception, not in its `details`, so that no log or trace writes it.
 */
const currents = new WeakMap<
	Exception,
	{ readonly entity: object; frame?: Exception }
>();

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
	if (show) currents.set(conflict, { entity });
	throw conflict;
}

/** The exceptions of `error`'s chain, from `error` down. */
function chainOf(error: Exception): Exception[] {
	const chain: Exception[] = [];
	for (
		let current: unknown = error;
		current instanceof Exception;
		current = current.cause
	) {
		chain.push(current);
	}
	return chain;
}

/**
 * Called by a use case with what it throws: the first use case that passes
 * up a conflict whose entity is kept, the one whose step raised it, is the
 * only one that may show it.
 */
export function keepConflictFrame(thrown: unknown): void {
	if (!(thrown instanceof Exception)) return;
	for (const each of chainOf(thrown).slice(1)) {
		const kept = currents.get(each);
		if (kept !== undefined && kept.frame === undefined) kept.frame = thrown;
	}
}

/**
 * The entity as stored when `raised`, the exception first raised under the
 * name of `error`, was thrown by the version step of a standard use case,
 * and only when `error` crossed exactly one use case on its way up, that
 * use case itself (the exception it passed the conflict up as, not one with
 * its name): the use case the operation invoked is then the one that
 * compared the version. A conflict a dependency raised, also one a use case
 * written by hand caught and threw again, or one a repository call written
 * by hand raised, has none.
 */
export function currentOf(
	error: Exception,
	raised: Exception,
): object | undefined {
	const kept = currents.get(raised);
	if (kept?.frame === undefined) return undefined;
	const crossed = chainOf(error).filter(
		(each) => each.layer === ExceptionLayers.UseCase,
	);
	return crossed.length === 1 && crossed[0] === kept.frame
		? kept.entity
		: undefined;
}
