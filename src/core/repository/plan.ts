import type { Condition, ParsedWhere } from "./conditions";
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
 * keys serves only a range of the key it is ordered by, or the start of the
 * text of its `startsWith`. `contains` filters what other conditions reach.
 * The rest is a `scan`.
 *
 * The branches of an `or` filter what the other conditions reach. When those
 * reach nothing by themselves, each branch is planned along with them: one
 * that is a `scan` makes the query one, and otherwise `access` is the
 * costliest of `branches`.
 *
 * With `ranges` as `"none"`, no index serves a query with an operator. With
 * `ranges`, an index serves a query with ranges only when it is ordered
 * by the key of the only one, and the branches of an `or` are not read one by
 * one. It reads nothing, and expects a query `prepareQuery` checked.
 */
export function planQuery(
	given: PlannedRepository,
	{ where, orderBy }: PlannedQuery = {},
): RepositoryPlan {
	const first = orderBy?.[0]?.key;
	const all = [...(where?.all ?? [])];
	// Without its indexes, such a provider filters by an operator only what
	// an id or a unique key finds.
	const filtered =
		(where?.any?.length ?? 0) > 0 ||
		all.some(([, { kind }]) => kind === "not" || kind === "text");
	if (given.ranges === "none" && filtered) {
		return planAll({ unique: given.unique }, all, first);
	}
	const repository = given;
	const plan = planAll(repository, all, first);
	if (plan !== SCAN || where?.any === undefined) return plan;
	if (repository.ranges !== undefined && where.any.length > 0) return SCAN;
	const branches = where.any.map((branch) =>
		planAll(repository, [...all, ...branch], first),
	);
	if (branches.includes(SCAN)) return SCAN;
	const access =
		(["index", "unique"] as const).find((kind) =>
			branches.some((branch) => branch.access === kind),
		) ?? "id";
	return Object.freeze({ access, branches: Object.freeze(branches) });
}

/** How conditions that must all hold reach their rows, for a query whose first order is `first`. */
function planAll(
	repository: PlannedRepository,
	conditions: readonly (readonly [string, Condition])[],
	first: string | undefined,
): RepositoryPlan {
	const looked = new Set<string>();
	const equal = new Set<string>();
	// What an index serves by the order of a key: of its values, or of their folded text.
	const ranged = new Set<string>();
	const started = new Set<string>();
	for (const [key, condition] of conditions) {
		const { kind } = condition;
		if (kind === "range") ranged.add(key);
		else if (kind === "text") {
			if (condition.match === "startsWith") {
				(condition.exact ? ranged : started).add(key);
			}
		} else if (kind !== "not") {
			looked.add(key);
			if (kind !== "in") equal.add(key);
		}
	}
	if (looked.has("id")) return ID;
	if (repository.unique.some((key) => looked.has(key))) return UNIQUE;
	let best: { readonly name: string; readonly rank: number } | undefined;
	for (const [name, { where, orderBy, startsWith }] of Object.entries(
		repository.indexes ?? {},
	)) {
		// One with `search` has none of the three: only `search` reads it.
		const inOrder =
			(orderBy !== undefined && ranged.has(orderBy)) ||
			(startsWith !== undefined && started.has(startsWith));
		if (!where.every((key) => equal.has(key))) continue;
		const served = repository.ranges === "indexed" && inOrder ? 1 : 0;
		if (repository.ranges !== undefined && ranged.size + started.size > served)
			continue;
		if (where.length === 0 && !inOrder) continue;
		// The rows a text starts are sorted once found, by that same key.
		const order = orderBy ?? (inOrder ? startsWith : undefined);
		if (first !== undefined && order !== first) continue;
		const rank = where.length * 2 + (inOrder ? 1 : 0);
		if (best === undefined || rank > best.rank) best = { name, rank };
	}
	return best === undefined
		? SCAN
		: Object.freeze({ access: "index", index: best.name });
}
