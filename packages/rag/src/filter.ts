import type { Chunk, Filter, Metadata } from "./types";

/**
 * What a filter means for a chunk: its metadata, with its `kind` and `name`.
 *
 * @internal
 */
export function filterableOf({ kind, name, metadata }: Chunk): Metadata {
	return { ...metadata, kind, name };
}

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
