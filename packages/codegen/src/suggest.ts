/** The number of single-character edits (insert, delete, replace) between two strings. */
export function editDistance(a: string, b: string): number {
	if (a === b) return 0;
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			current[j] = Math.min(
				(previous[j] as number) + 1,
				(current[j - 1] as number) + 1,
				(previous[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		}
		previous = current;
	}
	return previous[b.length] as number;
}

/** A name shorter than this is matched only by case. */
const SHORT_NAME = 3;

/**
 * The one name of `among` that `name` was most likely meant to be, or
 * `undefined` when there is no single one: a name that differs only in case,
 * else the only name within two edits (one for a name of three characters or
 * fewer). A name of one or two characters gets only a name that differs in
 * case: so short a name says too little to guess from. Two candidates as close
 * as each other suggest nothing.
 */
export function suggestionOf(
	name: string,
	among: Iterable<string>,
): string | undefined {
	const candidates = [...new Set(among)].filter(
		(candidate) => candidate !== name,
	);
	const lower = name.toLowerCase();
	const sameCase = candidates.filter(
		(candidate) => candidate.toLowerCase() === lower,
	);
	if (sameCase.length === 1) return sameCase[0];
	if (sameCase.length > 1) return undefined;
	if (name.length < SHORT_NAME) return undefined;
	const limit = name.length <= 3 ? 1 : 2;
	let best: string | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	let ties = 0;
	for (const candidate of candidates) {
		const distance = editDistance(lower, candidate.toLowerCase());
		if (distance > limit) continue;
		if (distance < bestDistance) {
			best = candidate;
			bestDistance = distance;
			ties = 1;
		} else if (distance === bestDistance) {
			ties++;
		}
	}
	return ties === 1 ? best : undefined;
}
