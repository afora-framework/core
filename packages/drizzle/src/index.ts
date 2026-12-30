import { InvalidRepositoryDeclaration } from "@afora/core";
import { dialectNamed } from "./dialect";
import type { DrizzleDialect } from "./table";

export type {
	DrizzleDatabase,
	DrizzleProvider,
	DrizzleProviderOptions,
	DrizzleTable,
} from "./provider";
export { drizzleProvider } from "./provider";
export type { DrizzleSequencesTable } from "./sequences";
export { drizzleSequencesTable } from "./sequences";
export type {
	DrizzleColumnOverride,
	DrizzleDialect,
	DrizzleTableIndex,
	DrizzleTableOf,
	DrizzleTableOptions,
} from "./table";
export { drizzleTableOf } from "./table";

/** The provider catalog entries for `afora-codegen --providers`. */
export const providers = [
	{ name: "drizzle", module: "@afora/drizzle", export: "drizzleProvider" },
] as const;

/**
 * The provider catalog entries for `afora-codegen --providers` with the
 * tables generated from the spec, by `drizzleTableOf`: for one dialect
 * `schema.ts`, given to the provider as its `tables`; for more than one,
 * `schema.sqlite.ts`, `schema.pg.ts` and `schema.mysql.ts`, and the provider
 * takes the `tables` of your choice. An entity with a sequence adds the table of the
 * counters (`drizzleSequencesTable`).
 */
export function drizzleCatalogOf(options: {
	readonly dialect: DrizzleDialect | readonly DrizzleDialect[];
}) {
	const dialects =
		typeof options?.dialect === "string" ? [options.dialect] : options?.dialect;
	if (
		!Array.isArray(dialects) ||
		dialects.length === 0 ||
		dialects.some((dialect) => dialectNamed(dialect) === undefined)
	) {
		throw new InvalidRepositoryDeclaration({
			source: "drizzleCatalogOf",
			details: {
				reason:
					'Expected dialect to be "sqlite", "postgres", "mysql" or a list of them.',
			},
		});
	}
	return [
		{
			...providers[0],
			tables: {
				export: "drizzleTableOf",
				dialect: options.dialect,
				sequences: "drizzleSequencesTable",
			},
		},
	] as const;
}
