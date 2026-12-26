/**
 * The formulas of packages a spec is read with (#654), with the plugins they
 * bring. It imports no other module of codegen, so that `catalog.ts`, which
 * every reader asks by name, can look here for what is not a standard one.
 *
 * Reading a spec is synchronous, from `deriveSpec` on: `useFormulasOf` says
 * there which formulas are read with, and `scopeOf` says it again for a spec
 * completed before.
 */
import type { AnyRecordPlugin } from "@afora/core";
import {
	type AnyFormula,
	type FormulaCatalogEntry,
	StdFormulas,
} from "@afora/core/experimental";
import type { SpecIssue } from "./spec/types";

/** What a formula, or a plugin of one, is imported by. */
export interface PackageExport {
	/** The package, or a path relative to the output directory. */
	readonly module: string;
	/** The export with the catalog. */
	readonly export: string;
}

/** The formulas a spec can list, and what those of packages bring with them. */
export interface InstalledFormulas {
	readonly formulas: Readonly<Record<string, AnyFormula>>;
	/** What makes each with its options. */
	readonly context: object;
	/** Where each formula of a package comes from, by name. */
	readonly exports: ReadonlyMap<string, PackageExport>;
	readonly recordPlugins: ReadonlyMap<
		string,
		PackageExport & { readonly plugin: AnyRecordPlugin }
	>;
	readonly useCasePlugins: ReadonlyMap<
		string,
		PackageExport & {
			readonly version: string;
			readonly description?: string;
			readonly actions: readonly string[];
			readonly plugins: readonly string[];
		}
	>;
	/** What is wrong with the entries. */
	readonly issues: readonly SpecIssue[];
}

const NONE: InstalledFormulas = {
	formulas: StdFormulas.formulas as unknown as InstalledFormulas["formulas"],
	context: StdFormulas.context,
	exports: new Map(),
	recordPlugins: new Map(),
	useCasePlugins: new Map(),
	issues: [],
};

let current = NONE;
const bySpec = new WeakMap<object, InstalledFormulas>();
const byEntries = new WeakMap<object, InstalledFormulas>();

/** The formulas the spec that is being read can list. */
export const installedFormulas = (): InstalledFormulas => current;

/**
 * Reads `spec` with the formulas of `entries`, which `build` makes once;
 * without entries, with those it was completed with, or the standard ones.
 */
export function useFormulasOf(
	spec: object | undefined,
	entries: readonly FormulaCatalogEntry[] | undefined,
	build: (
		entries: readonly FormulaCatalogEntry[],
		std: InstalledFormulas,
	) => InstalledFormulas,
): void {
	if (entries === undefined) {
		current = (spec && bySpec.get(spec)) ?? NONE;
		return;
	}
	const known = byEntries.get(entries);
	current = known ?? (entries.length === 0 ? NONE : build(entries, NONE));
	if (known === undefined) byEntries.set(entries, current);
}

/** Says that the complete spec `spec` was read with the formulas of now. */
export const keepFormulasOf = (spec: object): void => {
	bySpec.set(spec, current);
};

/** Reads the complete spec `spec` with the formulas it was completed with; any other as the last one was. */
export const resumeFormulasOf = (spec: object): void => {
	current = bySpec.get(spec) ?? current;
};
