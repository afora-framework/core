/**
 * What `retrievable` and `retrieve` of `@afora/rag` refuse when the
 * application loads, told by the validator: codegen runs none of the code of a
 * package, so the rules are written again here.
 */

import { installedFormulas } from "./formula-installed";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

/** The names of the metadata of the index, which no filter takes. */
const RESERVED = ["entity", "row", "owner", "tenant"];

/** The `retrievable` of an entity, with its place in `formulas`. */
function retrievableOf(entity: Decl | undefined) {
	const listed = entity?.spec.formulas;
	const at = Array.isArray(listed)
		? listed.findIndex(
				(entry) => isObject(entry) && entry.use === "retrievable",
			)
		: -1;
	return at < 0
		? undefined
		: { at, entry: (listed as Record<string, unknown>[])[at] };
}

export function checkRetrieval(
	own: readonly Decl[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	// only the package's own formula and use case are known here
	if (
		installedFormulas().useCasePlugins.get("retrieve")?.export !== "RagFormulas"
	) {
		return;
	}
	for (const decl of own) {
		const { spec, name } = decl;
		if (decl.kind === "entity") {
			const found = retrievableOf(decl);
			const filters = found?.entry?.filters;
			for (const key of Array.isArray(filters) ? filters : []) {
				if (!RESERVED.includes(key as string)) continue;
				issues.push(
					issue(
						["entities", name, "formulas", found?.at as number, "filters"],
						"invalid_formula_option",
						`The filter "${key}" has a name the index keeps for itself (${RESERVED.join(", ")}): rename the key.`,
					),
				);
			}
		}
		if (decl.kind !== "useCase" || spec.generic !== "retrieve") continue;
		const path = ["useCases", name];
		const { access, options, repository } = spec;
		if (!isObject(access)) {
			issues.push(
				issue(
					path,
					"invalid_access",
					'"retrieve" needs "access": who may search, as { "scopes": [...] }, or { "public": true } if anyone may.',
				),
			);
		} else if (access.owner !== undefined || access.context !== undefined) {
			issues.push(
				issue(
					[...path, "access"],
					"invalid_access",
					'The access of "retrieve" takes no "owner" and no "context": an entity with ownable is searched for its owner by itself.',
				),
			);
		}
		if (
			isObject(options) &&
			options.owner !== undefined &&
			options.owner !== false
		) {
			issues.push(
				issue(
					[...path, "options", "owner"],
					"invalid_generic_option",
					'The option "owner" of "retrieve" is false, or left out.',
				),
			);
		}
		const held = scope.decls.get(String(repository))?.spec.entity;
		const entity = scope.decls.get(String(held));
		if (entity?.kind === "entity" && !retrievableOf(entity)) {
			issues.push(
				issue(
					[...path, "repository"],
					"generic_unavailable",
					`"retrieve" searches what "retrievable" indexes: add to "${entity.name}" "formulas": [{ "use": "retrievable", "text": ["..."] }].`,
				),
			);
		}
	}
}
