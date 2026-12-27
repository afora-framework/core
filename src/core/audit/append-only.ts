import type { RepositoryState } from "../repository/state";
import type { AnyRepositoryEntity } from "../repository/types/repository.interface";
import { WRITE_ACTIONS } from "./actions";

const entities = new WeakSet<object>();

/** Notes that the entries of `Entity`, and of the classes that extend it, are only ever added by afora. @internal */
export function markAppendOnly(Entity: object): void {
	entities.add(Entity);
}

/** Whether `entity` is the one of the audit log, or extends it. */
export function isAppendOnly(entity: AnyRepositoryEntity): boolean {
	for (
		let current: unknown = entity;
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		if (entities.has(current)) return true;
	}
	return false;
}

/** Why a repository of the log of `entity` cannot be declared so, if it cannot. */
export function appendOnlyRefusal(
	entityName: string,
	{
		actions,
		audit,
		hasParents,
	}: {
		readonly actions: readonly unknown[];
		readonly audit: boolean;
		readonly hasParents: boolean;
	},
): string | undefined {
	const write = actions.find((action) => WRITE_ACTIONS.has(action));
	if (write !== undefined) {
		return `"${String(write)}" is not an action of ${entityName}: the audit log is only added to, by the writes it tells of.`;
	}
	if (audit) return `${entityName} is the audit log, which is not audited.`;
	return hasParents
		? `${entityName} is the audit log: a delete of a parent cannot remove its entries.`
		: undefined;
}

/**
 * Whether a write through the repository of `state` may leave an entry: its
 * own, or that of a repository its delete cascades to.
 */
export function leavesEntries(
	state: RepositoryState | undefined,
	stateOf: (repository: object) => RepositoryState | undefined,
	seen = new Set<RepositoryState>(),
): boolean {
	if (state === undefined || seen.has(state)) return false;
	if (state.audit === "writes") return true;
	if (state.children === undefined) return false;
	seen.add(state);
	return state.children.some(({ repository }) =>
		leavesEntries(stateOf(repository), stateOf, seen),
	);
}
