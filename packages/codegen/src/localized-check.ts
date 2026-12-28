/** What a localized field needs of its spec and of the value it holds. */
import type { Field } from "./model";
import { issue, type Scope } from "./scope";
import type { SpecIssue } from "./spec/types";

/** Whether `name`, a standard or declared property, is unique. */
function isUnique(
	name: string,
	scope: Scope,
	seen = new Set<string>(),
): boolean {
	if (name === "slug") return true;
	const decl = scope.decls.get(name);
	if (decl === undefined || seen.has(name)) return false;
	seen.add(name);
	const { base, with: options } = decl.spec as {
		readonly base?: unknown;
		readonly with?: { readonly unique?: unknown };
	};
	if (options?.unique === true) return true;
	return typeof base === "string" && isUnique(base, scope, seen);
}

export function checkLocalized(
	of: Field,
	path: readonly (string | number)[],
	scope: Scope,
	owner: string,
	issues: SpecIssue[],
): void {
	const fail = (message: string) =>
		issues.push(issue(path, "invalid_localized", message));
	if (scope.languages === undefined) {
		fail(
			'A localized field needs the top-level "languages": { "default": "pt", "others": ["en"] }.',
		);
	}
	if (owner === "environment") {
		fail("An environment variable is a property, not a localized field.");
	}
	if (of.kind === "money" && typeof of.currency !== "string") {
		fail('A localized amount of money takes one "currency".');
	}
	if (of.kind !== "type") return;
	const decl = scope.decls.get(of.type);
	if (decl !== undefined && decl.kind !== "property") {
		fail(
			`"${of.type}" is a ${decl.kind}: a localized field holds one value per language.`,
		);
	} else if (decl === undefined && /^[A-Z]/.test(of.type)) {
		fail(`"${of.type}" is not declared.`);
	} else if (of.with?.unique === true || isUnique(of.type, scope)) {
		fail(`"${of.type}" is unique, which one value per language cannot be.`);
	}
}

/**
 * The localized field a path as `title.pt` reads and its language, or why it
 * cannot; `undefined` for a key that is no path into a localized field.
 */
export function localizedPath(
	key: string,
	fields: Readonly<Record<string, Field>>,
	scope: Scope,
): { readonly base: string; readonly refusal?: string } | undefined {
	const dot = key.indexOf(".");
	if (dot < 0 || Object.hasOwn(fields, key)) return undefined;
	const base = key.slice(0, dot);
	const field = Object.hasOwn(fields, base) ? fields[base] : undefined;
	if (field?.kind !== "localized" || field.list) return undefined;
	const tags = scope.languages
		? [scope.languages.default, ...scope.languages.others]
		: [];
	const tag = key.slice(dot + 1);
	return tags.includes(tag)
		? { base }
		: {
				base,
				refusal: `"${tag}" is not a language of "${base}": ${tags.join(", ")}.`,
			};
}
