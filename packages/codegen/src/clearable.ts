import { type Field, parseFields } from "./model";
import { issue, type Scope } from "./scope";
import type { SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];

/** `clearable` of a field object, checked: a clearable key is always optional. */
export function clearableIn(
	value: Readonly<Record<string, unknown>>,
	path: Path,
	issues: SpecIssue[],
): boolean {
	const { clearable, optional } = value;
	if (clearable !== undefined && typeof clearable !== "boolean") {
		issues.push(
			issue(
				[...path, "clearable"],
				"invalid_field",
				'"clearable" must be a boolean.',
			),
		);
		return false;
	}
	if (clearable === true && optional === false) {
		issues.push(
			issue(
				[...path, "clearable"],
				"invalid_field",
				"A clearable key is optional: a key left out stays as it is.",
			),
		);
	}
	return clearable === true;
}

/** Where `fields` hold a clearable one: here, or in a blueprint they hold. */
function clearablePathOf(
	fields: Readonly<Record<string, Field>>,
	scope: Scope,
	seen: Set<string>,
): Path | undefined {
	const inside = (target: Field | { type: string } | { fields: object }) => {
		if ("fields" in target) {
			return clearablePathOf(
				target.fields as Readonly<Record<string, Field>>,
				scope,
				seen,
			);
		}
		if (!("type" in target)) return undefined;
		const decl = scope.decls.get(target.type);
		// A record or an entity is checked where it is declared.
		if (decl?.kind !== "blueprint" || seen.has(decl.name)) return undefined;
		seen.add(decl.name);
		return clearablePathOf(
			parseFields(decl.spec.fields, [], []) ?? {},
			scope,
			seen,
		);
	};
	for (const [key, field] of Object.entries(fields)) {
		if (field.clearable) return [key];
		const targets =
			field.kind === "variant" ? Object.values(field.variants) : [field];
		for (const target of targets) {
			const found = inside(target);
			if (found) return [key, ...found];
		}
	}
	return undefined;
}

/**
 * Refuses a clearable key in what is stored or read from the environment:
 * there, a key with no value is absent, never `null`.
 */
export function checkNotClearable(
	fields: Readonly<Record<string, Field>>,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const found = clearablePathOf(fields, scope, new Set());
	if (!found) return;
	issues.push(
		issue(
			[...path, found[0] as string],
			"invalid_field",
			`"${found.join(".")}" is clearable, which only the input of a use case can be: here a key with no value is absent. Use "optional".`,
		),
	);
}
