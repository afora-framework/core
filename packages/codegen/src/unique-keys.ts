import { recordPlugin } from "./catalog";
import { fieldsOfDecl, flagOf } from "./graph";
import type { Decl, Scope } from "./scope";

/** The unique keys of an entity: `id`, `unique`, unique properties and unique keys of plugins. */
export function uniqueKeysOf(decl: Decl, scope: Scope): Set<string> {
	const unique = new Set<string>(["id"]);
	if (Array.isArray(decl.spec.unique)) {
		for (const key of decl.spec.unique)
			if (typeof key === "string") unique.add(key);
	}
	for (const [key, field] of Object.entries(fieldsOfDecl(decl) ?? {})) {
		if (flagOf(field, "unique", scope)) unique.add(key);
	}
	if (Array.isArray(decl.spec.plugins)) {
		for (const name of decl.spec.plugins) {
			const plugin = typeof name === "string" ? recordPlugin(name) : undefined;
			for (const key of plugin?.unique ?? []) unique.add(key);
		}
	}
	return unique;
}
