import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The catalogs codegen takes: those a module gives by the flag that names it, and `queues`, which only packages give. */
export type CatalogKey =
	| "providers"
	| "stages"
	| "policies"
	| "services"
	| "formulas"
	| "queues";

/**
 * The catalog a module exports, as `--providers`, `--stages`, `--policies`,
 * `--services` and `--formulas` read it: the export named `key`, or the default export,
 * an array of entries (`{ name, module, export, ... }`). `path` is resolved
 * from the current directory; `undefined` gives `undefined`. Throws when the
 * module exports no array. The module is imported, so its code runs: give
 * only modules of the project.
 */
export async function loadCatalog<Entry>(
	path: string | undefined,
	key: CatalogKey,
): Promise<readonly Entry[] | undefined> {
	if (path === undefined) return undefined;
	const module = (await import(pathToFileURL(resolve(path)).href)) as Record<
		string,
		unknown
	>;
	const entries = module[key] ?? module.default;
	if (!Array.isArray(entries)) {
		throw new Error(
			`${path} must export \`${key}\` (or a default export): an array of { name, module, export }.`,
		);
	}
	return entries as Entry[];
}
