/** The edits (insert, delete, replace) that turn `a` into `b`. */
function distanceOf(a: string, b: string): number {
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

/**
 * The one name of `among` that `name` was most likely meant to be: the only
 * one that differs in case, else the only closest one within two edits (one
 * for a name of three characters, none for a shorter one).
 */
export function nearestName(
	name: string,
	among: readonly string[],
): string | undefined {
	const lower = name.toLowerCase();
	const sameCase = among.filter((other) => other.toLowerCase() === lower);
	if (sameCase.length > 0)
		return sameCase.length === 1 ? sameCase[0] : undefined;
	if (name.length < 3) return undefined;
	const limit = name.length === 3 ? 1 : 2;
	const near = among
		.map((other) => [other, distanceOf(lower, other.toLowerCase())] as const)
		.filter(([, distance]) => distance <= limit)
		.sort((a, b) => a[1] - b[1]);
	return near.length === 1 || (near[0] && near[0][1] < (near[1]?.[1] ?? 0))
		? near[0]?.[0]
		: undefined;
}
