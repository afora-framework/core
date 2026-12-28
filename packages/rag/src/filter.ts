import type { Filter, Metadata } from "./types";

/**
 * Whether `metadata` passes `filter`: every key of the filter is there with
 * the same value, or with a list that contains it. No filter lets all pass.
 *
 * @internal
 */
export function matchesFilter(
	metadata: Metadata,
	filter: Filter | undefined,
): boolean {
	return Object.entries(filter ?? {}).every(([key, expected]) => {
		if (!Object.hasOwn(metadata, key)) return false;
		const value = metadata[key];
		return Array.isArray(value) ? value.includes(expected) : value === expected;
	});
}
