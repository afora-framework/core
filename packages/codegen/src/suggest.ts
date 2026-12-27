/**
 * The number of single-character edits (insert, delete, replace) between two
 * strings. Past `limit` it is only some number above it: what is further from
 * the diagonal than the limit is not looked at, so long names cost no more
 * than their length.
 */
export function editDistance(
	a: string,
	b: string,
	limit = Number.POSITIVE_INFINITY,
): number {
	if (a === b) return 0;
	const over = limit + 1;
	if (Math.abs(a.length - b.length) > limit) return over;
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		const from = Math.max(1, i - limit);
		const to = Math.min(b.length, i + limit);
		let least = from === 1 ? i : over;
		for (let j = from; j <= to; j++) {
			const edits = Math.min(
				(previous[j] ?? over) + 1,
				(current[j - 1] ?? over) + 1,
				(previous[j - 1] ?? over) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			current[j] = edits;
			least = Math.min(least, edits);
		}
		if (least > limit) return over;
		previous = current;
	}
	return previous[b.length] ?? over;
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
		const distance = editDistance(lower, candidate.toLowerCase(), limit);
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

/** The names of `among` within two edits of `name` (one for three characters or fewer), at most three, the closest first. */
export function closestTo(name: string, among: Iterable<string>): string[] {
	const limit = name.length <= SHORT_NAME ? 1 : 2;
	const lower = name.toLowerCase();
	return [...new Set(among)]
		.map((candidate) => ({
			candidate,
			distance: editDistance(lower, candidate.toLowerCase(), limit),
		}))
		.filter(({ distance }) => distance <= limit)
		.sort((a, b) => a.distance - b.distance)
		.slice(0, 3)
		.map(({ candidate }) => candidate);
}
