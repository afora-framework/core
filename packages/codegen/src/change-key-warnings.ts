import { recordPlugin } from "./catalog";
import { keeperOf } from "./kept-keys";
import type { Scope } from "./scope";
import type { SpecIssue } from "./spec/types";

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/**
 * A key listed in `change` that a plugin of the record or entity has and does
 * not open to change: nothing is generated for it, since TypeScript does not
 * take it there. A key a plugin keeps is an issue of `validateSpec` instead.
 */
export function changeKeysLeftOut(scope: Scope): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "entity" && decl.kind !== "record") continue;
		const plugins = stringsOf(decl.spec.plugins);
		for (const [index, key] of stringsOf(decl.spec.change).entries()) {
			const has = plugins.filter((name) =>
				recordPlugin(name)?.keys.includes(key),
			);
			if (
				has.length === 0 ||
				has.some((name) => recordPlugin(name)?.change.includes(key)) ||
				keeperOf(key, plugins) !== undefined
			) {
				continue;
			}
			warnings.push({
				path: [
					decl.kind === "entity" ? "entities" : "records",
					decl.name,
					"change",
					index,
				],
				code: "change_key_left_out",
				message: `"${key}" is a key of the plugin "${has[0]}", which does not open it to change: it is left out of the "change" of "${decl.name}" in the generated code. Remove it, and write the key with what the plugin gives.`,
			});
		}
	}
	return warnings;
}
