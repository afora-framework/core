import type {
	ProviderPatchOptions,
	RepositoryData,
} from "@afora/core/adapters";
import { type Column, isNull, type SQL, sql } from "drizzle-orm";
import { type KeptColumn, withKept } from "./folded";

/** What a patch reads of a table and of how its values are stored. */
export interface PatchTable {
	/** The name of the repository, for its errors. */
	readonly name: string;
	/** The columns by data key. */
	readonly columns: Readonly<Record<string, Column>>;
	/** The key of the Drizzle table of each data key. */
	readonly property: Readonly<Record<string, string>>;
	/** The columns of folded text and of words. */
	readonly kept: readonly KeptColumn[];
	readonly toColumn: (column: Column, value: unknown) => unknown;
	readonly invalid: (reason: string) => never;
	/** The value of one language of a localized field, for a key that reads one. */
	readonly languageOf?: (key: string) => SQL | undefined;
}

/**
 * What the `UPDATE` of a patch sets: the values of `set`, `NULL` for the
 * keys it clears, the folded text and the words of both where the table keeps them, and, for a versioned entity, the version one higher (a row
 * with none counts as 1).
 */
export function patchChangesOf(
	{ name, columns, property, kept, toColumn, invalid }: PatchTable,
	set: RepositoryData,
	{ clear = [], versioned }: ProviderPatchOptions,
): Record<string, unknown> {
	const changes: Record<string, unknown> = {};
	const store = (key: string, stored: (column: Column) => unknown): void => {
		const column = columns[key];
		if (column === undefined) {
			invalid(`"${key}" has no column in the table of "${name}".`);
		}
		changes[property[key] as string] = stored(column as Column);
	};
	for (const [key, value] of Object.entries(set)) {
		if (value !== undefined) store(key, (column) => toColumn(column, value));
	}
	for (const key of clear) store(key, () => null);
	if (versioned) {
		store("version", (column) => sql`coalesce(${column}, 1) + 1`);
	}
	const written = Object.keys(set).filter((key) => set[key] !== undefined);
	return withKept(changes, kept, set, [...written, ...clear]);
}

/** The conditions of the keys the stored row must have no value for. */
export function absentConditionsOf(
	{ name, columns, invalid, languageOf }: PatchTable,
	{ absent = [] }: ProviderPatchOptions,
): SQL[] {
	return absent.map((key) =>
		isNull(
			columns[key] ??
				languageOf?.(key) ??
				invalid(`"${key}" has no column in the table of "${name}".`),
		),
	);
}
