/**
 * The `parts` of a use case: what `useCaseOf` and `commandOf` refuse of them,
 * told by `validateSpec` before anything is generated. The blueprint is
 * checked with the others of the use case.
 */

import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];
type Json = Readonly<Record<string, unknown>>;

/** Reports what a use case with `parts` cannot also be. */
export function checkParts(spec: Json, path: Path, issues: SpecIssue[]): void {
	const { parts, implementation, idempotent, live, route } = spec;
	if (parts === undefined) return;
	const bad = (at: Path, message: string) =>
		issues.push(issue([...path, ...at], "invalid_parts", message));
	if (isObject(implementation) && implementation.steps !== undefined) {
		bad(
			["parts"],
			'"parts" is for a hand-written execute that yields them: steps yield nothing. Give the implementation as { "import": "./file.ts#Class" }.',
		);
	}
	if (idempotent === true) {
		bad(
			["parts"],
			"A use case with parts cannot be idempotent: a repeated call gets the stored answer, without the parts.",
		);
	}
	if (live !== undefined) {
		bad(
			["parts"],
			"A use case with parts cannot be live: a client that follows a use case is sent its answer, not parts.",
		);
	}
	if (
		isObject(route) &&
		isObject(route.setCookie) &&
		Object.keys(route.setCookie).length > 0
	) {
		bad(
			["route", "setCookie"],
			"Parts send the status and the headers before the response is known: a use case that answers in parts cannot set cookies.",
		);
	}
}

/** The names a use case depends on, a standard one by its options. */
function dependenciesOf(spec: Json): unknown[] {
	const given =
		spec.dependencies ??
		(isObject(spec.options) ? spec.options.dependencies : undefined);
	return isObject(given) ? Object.values(given) : [];
}

/** The use case with `parts` that `name` is or depends on, at any depth. */
function reached(
	name: unknown,
	scope: Scope,
	seen: Set<unknown>,
): string | undefined {
	if (typeof name !== "string" || seen.has(name)) return undefined;
	seen.add(name);
	const decl = scope.decls.get(name);
	if (decl?.kind !== "useCase") return undefined;
	if (decl.spec.parts !== undefined) return name;
	for (const dependency of dependenciesOf(decl.spec)) {
		const found = reached(dependency, scope, seen);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** Reports the operations of a command with `transaction: true` that reach a use case with `parts`. */
export function checkPartsTransaction(
	command: Decl,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { transaction, useCases } = command.spec;
	if (transaction !== true || !isObject(useCases)) return;
	const seen = new Set<unknown>();
	for (const [operation, value] of Object.entries(useCases)) {
		const names = isObject(value) ? dependenciesOf(value) : [value];
		for (const name of names) {
			const found = reached(name, scope, seen);
			if (found === undefined) continue;
			issues.push(
				issue(
					["commands", command.name, "useCases", operation],
					"invalid_parts",
					`"${found}" answers in parts, and a transaction would be held open for the whole stream: a command with "transaction": true cannot hold it, nor a use case that depends on it.`,
				),
			);
			return;
		}
	}
}
