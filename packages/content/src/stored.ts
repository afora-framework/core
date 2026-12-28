/** The values of a revision as the entry is declared today. */
import { stripUndeclared } from "@afora/core";
import type { Declared, ReturnedEntry } from "./revisions";
import { fields } from "./shared";

export type Read = (values: unknown) => Record<string, unknown>;

const isId = (value: unknown) => typeof value === "string";

/**
 * Reads stored values through the blueprint of the entry: a key, a nested key
 * or a language it no longer declares is left out, and so is a value the key
 * no longer takes. What a revision was stored with says nothing of what may
 * be shown now.
 */
export function storedReader(entry: ReturnedEntry, declared: Declared): Read {
	const { properties } = entry.entity.blueprint as unknown as {
		readonly properties: Readonly<Record<string, never>>;
	};
	const readers = declared.map(({ key, kind, input }) => {
		if (kind === "entity") {
			return [input.key, (held: unknown) => (isId(held) ? held : undefined)];
		}
		if (kind === "entity-list") {
			return [
				key,
				(held: unknown) =>
					Array.isArray(held) && held.every(isId) ? held : undefined,
			];
		}
		const one = fields(() => ({ [key]: properties[key] as never }));
		return [
			key,
			(held: unknown) => {
				const kept = stripUndeclared(one as never, { [key]: held });
				return (one as never as Checking).safeParse(kept).issues === undefined
					? (kept as Record<string, unknown>)[key]
					: undefined;
			},
		];
	}) as [string, (held: unknown) => unknown][];
	return (values) => {
		const stored = (values ?? {}) as Readonly<Record<string, unknown>>;
		const read: Record<string, unknown> = {};
		for (const [key, take] of readers) {
			if (!Object.hasOwn(stored, key)) continue;
			const value = take(stored[key]);
			if (value !== undefined) read[key] = value;
		}
		return read;
	};
}

interface Checking {
	safeParse(value: unknown): { readonly issues?: unknown };
}
