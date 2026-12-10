/** The edit distance of two words: insertions, deletions, substitutions and swaps of neighbors. */
export function distance(a: string, b: string): number {
	const rows = a.length + 1;
	const cols = b.length + 1;
	const d: number[] = new Array(rows * cols).fill(0);
	const at = (i: number, j: number) => d[i * cols + j] as number;
	for (let i = 0; i < rows; i++) d[i * cols] = i;
	for (let j = 0; j < cols; j++) d[j] = j;
	for (let i = 1; i < rows; i++) {
		for (let j = 1; j < cols; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let best = Math.min(
				at(i - 1, j) + 1,
				at(i, j - 1) + 1,
				at(i - 1, j - 1) + cost,
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				best = Math.min(best, at(i - 2, j - 2) + 1);
			}
			d[i * cols + j] = best;
		}
	}
	return at(a.length, b.length);
}

/**
 * The candidate nearest to `word`, when it is near enough to be a typo: at
 * most a third of its length away (one edit at least), compared without
 * case. `undefined` when none is, or when `word` is one of them.
 */
export function closest(
	word: string,
	candidates: Iterable<string>,
): string | undefined {
	const lower = word.toLowerCase();
	const limit = Math.max(1, Math.floor(word.length / 3));
	let best: string | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		if (candidate === word) return undefined;
		const d = distance(lower, candidate.toLowerCase());
		if (d < bestDistance) {
			best = candidate;
			bestDistance = d;
		}
	}
	return bestDistance <= limit ? best : undefined;
}
