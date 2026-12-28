/**
 * What the formulas of `@afora/content` refuse when the application loads,
 * told by the validator: codegen runs none of the code of a package, so the
 * rules are written again here.
 */

import { sensitivePathOf } from "@afora/core/experimental";
import { maskedKeysOf } from "./encrypted";
import { installedFormulas } from "./formula-installed";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { DeclarationBuilder } from "./validators/build";

const formulasOf = (decl: Decl): unknown[] => {
	const listed = decl.spec.formulas;
	return Array.isArray(listed)
		? listed.map((entry) => (isObject(entry) ? entry.use : entry))
		: [];
};

/** The first sensitive or encrypted key of the entity `decl`, at any depth. */
function hiddenKeyOf(decl: Decl, scope: Scope): string | undefined {
	const masked = maskedKeysOf(decl.spec);
	if (masked.length > 0) return masked[0];
	try {
		const built = new DeclarationBuilder(scope).declaration(decl.name);
		const { properties } = (built as { blueprint: { properties: object } })
			.blueprint;
		for (const key of Object.keys(properties)) {
			const path = sensitivePathOf(built as never, [key]);
			if (path !== undefined) return path;
		}
	} catch {
		// What cannot be built is told by its own issues.
	}
	return undefined;
}

export function checkContent(
	own: readonly Decl[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (
		installedFormulas().exports.get("revisioned")?.export !== "ContentFormulas"
	) {
		return;
	}
	const refuse = (decl: Decl, message: string) =>
		issues.push(
			issue(["entities", decl.name, "formulas"], "invalid_formula", message),
		);
	for (const decl of own) {
		if (decl.kind !== "entity") continue;
		const listed = formulasOf(decl);
		if (listed.includes("tree") && decl.spec.versioned !== true) {
			refuse(
				decl,
				`"${decl.name}" must be "versioned": a tree refuses it without.`,
			);
		}
		if (!listed.includes("revisioned")) continue;
		const fields = decl.spec.fields;
		const held = isObject(fields) ? fields.entry : undefined;
		if (typeof held !== "string") continue;
		const entry = scope.decls.get(held.replace(/\?$/, ""));
		if (entry?.kind !== "entity") continue;
		const hidden = hiddenKeyOf(entry, scope);
		if (hidden !== undefined) {
			refuse(
				decl,
				`"${hidden}" of ${entry.name} is sensitive or encrypted, and a revision is a copy of the entry: it takes no such key.`,
			);
		}
		const deletes = [...scope.decls.values()].some(
			({ kind, spec }) =>
				kind === "repository" &&
				spec.entity === entry.name &&
				spec.deletion !== "soft" &&
				Array.isArray(spec.actions) &&
				spec.actions.some((action) => /^delete(Many)?$/.test(action as string)),
		);
		if (deletes) {
			refuse(
				decl,
				`The repository of ${entry.name} deletes for good, and its revisions would be left with no entry: give it deletion "soft", or no "delete" action.`,
			);
		}
	}
}
