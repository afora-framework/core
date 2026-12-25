import { rootOf } from "./graph";
import { parseFields } from "./model";
import { issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import type { StepNames } from "./step-scope";
import { type StepType, typeAt } from "./step-types";
import { checkUseCase, parseReference } from "./use-case";

/** What tells the type of a reference of a step. */
interface References {
	readonly names: StepNames;
	readonly roots: ReadonlyMap<string, StepType>;
	readonly scope: Scope;
}

/**
 * Whether `text` is a reference to a value the spec declares as `json`, or to
 * something inside one. A value whose type the spec does not tell is not.
 */
export function isDeclaredJson(
	text: unknown,
	{ names, roots, scope }: References,
): text is string {
	const parsed = typeof text === "string" ? parseReference(text) : undefined;
	const type = parsed && (names.get(parsed.root) ?? roots.get(parsed.root));
	if (parsed === undefined || type === undefined) return false;
	return [...parsed.path, undefined].some((_, depth) => {
		const held = typeAt(type, parsed.path.slice(0, depth), scope);
		if ("missing" in held || held.kind !== "type" || held.untold) return false;
		const root = rootOf(held.type, scope);
		return root?.kind === "std" && root.info.name === "json";
	});
}

/** `json_in_where`, of the reads and patches of the steps of `scope`. */
export function jsonConditionsOf(scope: Scope): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	const inline = (value: unknown) =>
		isObject(value) ? parseFields(value, [], []) : undefined;
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "useCase" || decl.via !== undefined) continue;
		const { implementation } = decl.spec;
		if (!isObject(implementation) || !Array.isArray(implementation.steps)) {
			continue;
		}
		checkUseCase(decl, scope, inline, [], (message, at) =>
			warnings.push(issue(at, "json_in_where", message)),
		);
	}
	return warnings;
}
