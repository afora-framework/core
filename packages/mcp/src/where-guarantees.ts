/*
 * What a condition on the caller in a `where` guarantees. Only equality keeps
 * a read to the rows of the caller: a range, a text or a `not` holds for the
 * rows of others too, and so does a branch of an `or` beside one that says nothing of
 * the caller.
 */

const OPERATORS: ReadonlySet<string> = new Set([
	"gt",
	"gte",
	"lt",
	"lte",
	"not",
	"startsWith",
	"contains",
	"exact",
]);

type Leaf = readonly [path: string, leaf: unknown];

/**
 * Each value inside `value`, with its path: `where.organizer`. With `empty`, an
 * object or a list that holds none is one too, so that a condition such as
 * `{ not: { in: [] } }` is told.
 */
export function leavesOf(
	value: unknown,
	path = "",
	empty = false,
): [path: string, leaf: unknown][] {
	return typeof value === "object" &&
		value !== null &&
		!(empty && Object.keys(value).length === 0)
		? Object.entries(value).flatMap(([key, held]) =>
				leavesOf(held, path === "" ? key : `${path}.${key}`, empty),
			)
		: [[path, value]];
}

/** The parts of `path` after its `where`, if it has one. */
function partsOf(path: string): readonly string[] | undefined {
	const parts = path.split(".");
	const where = parts.indexOf("where");
	return where < 0 ? undefined : parts.slice(where + 1);
}

/** The key, or keys, the condition at `path` is on: `ownerId` for `0.where.or.1.ownerId`. */
export function keysOfCondition(path: string): string[] | undefined {
	const parts = partsOf(path);
	const branch = parts?.[0] === "or" && /^\d+$/.test(parts[1] ?? "");
	return parts?.slice(branch ? 2 : 0);
}

/**
 * Those of `callers`, the values of a step that read its caller, that keep it
 * to the rows of the caller; `leaves` are all of its values. The branches of
 * an `or` do when every one of them has such a condition.
 */
export function holdingCaller(
	callers: readonly Leaf[],
	leaves: readonly Leaf[],
): Leaf[] {
	const branchOf = (path: string): readonly [at: string, index: string][] => {
		const parts = partsOf(path);
		const [or, index = ""] = parts ?? [];
		return or === "or" && /^\d+$/.test(index)
			? [
					[
						path
							.split(".")
							.slice(0, -(parts?.length ?? 0))
							.join("."),
						index,
					],
				]
			: [];
	};
	const held = callers.filter(
		([path]) => !partsOf(path)?.some((part) => OPERATORS.has(part)),
	);
	const known = new Set(
		held.flatMap(([path]) => branchOf(path).map((one) => one.join())),
	);
	const open = new Set(
		leaves.flatMap(([path]) =>
			branchOf(path)
				.filter((one) => !known.has(one.join()))
				.map(([at]) => at),
		),
	);
	return held.filter(([path]) => !branchOf(path).some(([at]) => open.has(at)));
}

/** Whether the condition `query` gives, `{ where }` or a list of it, keeps to the rows of the caller. */
export function keepsToCaller(
	query: unknown,
	readsCaller: (leaf: unknown) => boolean,
): boolean {
	const leaves = leavesOf(query, "", true);
	return (
		holdingCaller(
			leaves.filter(([, leaf]) => readsCaller(leaf)),
			leaves,
		).length > 0
	);
}
