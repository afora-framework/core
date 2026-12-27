import type { AuditChange } from "./types/audit.interface";

/**
 * The most the changes of one entry take, in bytes of the JSON they are stored
 * as. A row of DynamoDB holds 400 KB, and counts up to half as much again for
 * the same JSON; the rest of the entry has room beside it.
 */
const MAX_CHANGES_BYTES = 131_072;

/**
 * The most levels of lists and objects in a value of an entry, which holds it
 * three levels down: DynamoDB takes 32 in a row.
 */
const MAX_VALUE_LEVELS = 24;

/** Whether `value` has more levels than an entry takes. */
export const isTooDeep = (value: unknown, levels = MAX_VALUE_LEVELS): boolean =>
	typeof value === "object" &&
	value !== null &&
	(levels === 0 ||
		Object.values(value).some((item) => isTooDeep(item, levels - 1)));

const encoder = new TextEncoder();
const bytesOf = (change: AuditChange): number =>
	encoder.encode(JSON.stringify(change)).length;

/** `change` without its values, marked as too large to be told. */
export const withoutValues = ({
	before: _before,
	after: _after,
	...rest
}: AuditChange): AuditChange => ({ ...rest, tooLarge: true });

/**
 * `changes`, within what an entry holds: the largest ones lose their values
 * until the others fit, so a small change is told beside a large one.
 */
export function bounded(
	changes: readonly AuditChange[],
): readonly AuditChange[] {
	const sizes = changes.map(bytesOf);
	let total = sizes.reduce((sum, size) => sum + size, 0);
	if (total <= MAX_CHANGES_BYTES) return changes;
	const kept = [...changes];
	const largest = [...sizes.keys()].sort(
		(a, b) => (sizes[b] as number) - (sizes[a] as number),
	);
	for (const index of largest) {
		if (total <= MAX_CHANGES_BYTES) break;
		const told = withoutValues(changes[index] as AuditChange);
		total += bytesOf(told) - (sizes[index] as number);
		kept[index] = told;
	}
	return kept;
}
