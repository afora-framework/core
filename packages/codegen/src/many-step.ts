import { checkIncrementBy, numericChangeKeysOf } from "./increment";
import { MAX_MANY, type ManyKind } from "./many-kinds";
import { checkPatchAction, checkPatchSet } from "./patch-step";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { uniqueKeysOf } from "./unique-keys";
import { isComputedValue, isLiteralEscape } from "./use-case";
import { keysOfWhere } from "./where-operators";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Fail = (
	code: string,
	message: string,
	key?: string | readonly (string | number)[],
	meant?: Parameters<typeof issue>[3],
) => void;

const holdsAny = (value: unknown): boolean =>
	Array.isArray(value) ? value.length > 0 : value !== undefined;

/**
 * Checks an action of `repository` that writes many rows, whose entity is
 * `entity`: it reads none of them, so an event, the children of a deleted row
 * or a row of an older version would be left out without a word.
 */
export function checkManyAction(
	kind: ManyKind,
	repository: Decl,
	entity: Decl,
	scope: Scope,
	path: Path,
	issues: SpecIssue[],
): void {
	const refuse = (reason: string) =>
		issues.push(issue(path, "many_unavailable", `"${kind}" ${reason}`));
	const cycle = kind === "deleteMany" ? "onDelete" : "onUpdate";
	const { events } = entity.spec;
	if (isObject(events) && holdsAny(events[cycle])) {
		refuse(
			`makes no event, and ${entity.name} has "${cycle}": read them with findMany and write each in an "each" step.`,
		);
	}
	if (kind !== "deleteMany") {
		checkPatchAction(repository, entity, path, issues, kind);
		if (
			kind === "incrementMany" &&
			numericChangeKeysOf(entity, scope).length === 0
		) {
			refuse(`needs a number key in the change list of ${entity.name}.`);
		}
		return;
	}
	const child = [...scope.decls.values()].find(
		({ kind: held, spec }) =>
			held === "repository" &&
			isObject(spec.parents) &&
			Object.values(spec.parents).some(
				(parent) => isObject(parent) && parent.repository === repository.name,
			),
	);
	if (child !== undefined) {
		refuse(
			`does not reach the children of what it deletes, and "${child.name}" names "${repository.name}" in "parents": read them with findMany and delete each in an "each" step.`,
		);
	}
}

/** Checks a step that writes many rows of `repository`, when it is known. */
export function checkManyStep(
	kind: ManyKind,
	step: Json,
	repository: Decl | undefined,
	context: {
		readonly scope: Scope;
		readonly keysOf: (entity: Decl) => readonly string[];
		readonly fail: Fail;
		readonly checkValue: (value: unknown, key: string) => void;
	},
): void {
	const { scope, fail, checkValue } = context;
	const { where, limit } = step;
	const found =
		typeof repository?.spec.entity === "string"
			? scope.decls.get(repository.spec.entity)
			: undefined;
	const entity = found?.kind === "entity" ? found : undefined;
	if (
		!Number.isInteger(limit) ||
		(limit as number) < 1 ||
		(limit as number) > MAX_MANY
	) {
		fail(
			"invalid_step",
			`${kind}.limit must be written in the step: the most rows it may write, from 1 to ${MAX_MANY}.`,
			"limit",
		);
	}
	if (
		!isObject(where) ||
		isLiteralEscape(where) ||
		isComputedValue(where) ||
		Object.keys(where).length === 0
	) {
		fail(
			"invalid_step",
			`${kind}.where must be written in the step, with at least one condition: a reference gives the value of a key, never the keys.`,
			"where",
		);
	} else {
		const known = entity === undefined ? undefined : context.keysOf(entity);
		for (const { key, path } of keysOfWhere(where, known ?? [], (message, at) =>
			fail("invalid_where", message, ["where", ...at]),
		)) {
			if (known === undefined || known.includes(key)) continue;
			fail(
				"unknown_key",
				`"${key}" is not a key of "${entity?.name}".`,
				["where", ...path],
				{ name: key, among: known },
			);
		}
		checkValue(where, "where");
	}
	if (kind === "deleteMany") return;
	const change = kind === "patchMany" ? "set" : "by";
	const written = step[change];
	if (kind === "patchMany") {
		checkPatchSet(written, repository, entity, scope, fail, kind);
		checkValue(written, "set");
	} else {
		checkIncrementBy(written, entity, scope, fail, checkValue, kind);
	}
	if (entity === undefined || !isObject(written)) return;
	const unique = uniqueKeysOf(entity, scope);
	const fields = isObject(entity.spec.fields) ? entity.spec.fields : {};
	for (const key of Object.keys(written)) {
		const field = fields[key];
		const why = unique.has(key)
			? "is unique, and every row would get the same"
			: isObject(field) && field.renamedFrom !== undefined
				? "was renamed, and a row may still hold its old key"
				: undefined;
		if (why === undefined) continue;
		fail("invalid_change_key", `"${key}" ${why}: write each entity.`, [
			change,
			key,
		]);
	}
}
