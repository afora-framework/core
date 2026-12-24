import type { ParsedWhere } from "./conditions";
import type {
	RepositoryIndex,
	RepositoryOrder,
	RepositoryPlan,
} from "./types/query.interface";

/** What the planner reads of a query: its conditions and its orders. */
export interface PlannedQuery {
	readonly where?: ParsedWhere;
	readonly orderBy?: readonly RepositoryOrder[];
}

/** What the planner reads of a repository: its unique keys and its indexes. */
export interface PlannedRepository {
	readonly unique: readonly string[];
	readonly indexes?: Readonly<Record<string, RepositoryIndex>>;
	/**
	 * Set for a provider that never filters rows by a range
	 * (`capabilities.indexedOperators`): it reads one through an index ordered
	 * by its key, or not at all.
	 */
	readonly ranges?: "indexed" | "none" | undefined;
}

const ID: RepositoryPlan = Object.freeze({ access: "id" });
const UNIQUE: RepositoryPlan = Object.freeze({ access: "unique" });
const SCAN: RepositoryPlan = Object.freeze({ access: "scan" });

/**
 * How `query` reaches its rows. A condition on `id`, or on another unique
 * key, by equality or `in` (a batch of key lookups) gives `id` or `unique`.
 * An index whose `where` keys all hold a condition by equality, and whose
 * `orderBy` is the first order of the query (when it has one), gives
 * `index`: the one with the most keys; on a tie, one ordered by a key the
 * query asks a range of, then the first declared. An index with no `where`
 * keys serves only a range of the key it is ordered by. The rest is a `scan`.
 * With `ranges`, an index serves a query with ranges only when it is
 * ordered by the key of the only one.
 * It reads nothing, and expects a query `prepareQuery` checked.
 */
export function planQuery(
	repository: PlannedRepository,
	query: PlannedQuery = {},
): RepositoryPlan {
	const looked = new Set<string>();
	const equal = new Set<string>();
	const ranged = new Set<string>();
	for (const [key, { kind }] of query.where?.all ?? []) {
		if (kind === "range") ranged.add(key);
		else {
			looked.add(key);
			if (kind !== "in") equal.add(key);
		}
	}
	if (looked.has("id")) return ID;
	if (repository.unique.some((key) => looked.has(key))) return UNIQUE;
	const first = query.orderBy?.[0]?.key;
	let best: { readonly name: string; readonly rank: number } | undefined;
	for (const [name, { where, orderBy }] of Object.entries(
		repository.indexes ?? {},
	)) {
		const inOrder = orderBy !== undefined && ranged.has(orderBy);
		if (!where.every((key) => equal.has(key))) continue;
		const served = repository.ranges === "indexed" && inOrder ? 1 : 0;
		if (repository.ranges !== undefined && ranged.size > served) continue;
		if (where.length === 0 && !inOrder) continue;
		if (first !== undefined && orderBy !== first) continue;
		const rank = where.length * 2 + (inOrder ? 1 : 0);
		if (best === undefined || rank > best.rank) best = { name, rank };
	}
	return best === undefined
		? SCAN
		: Object.freeze({ access: "index", index: best.name });
}
