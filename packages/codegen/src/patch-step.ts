import { isOptionalKey } from "./change-step";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { changeKeysOf, isLiteralEscape } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Fail = (
	code: string,
	message: string,
	key?: string | readonly string[],
	meant?: Parameters<typeof issue>[3],
) => void;

/** The fields of a `patch` step. Its `where` is a field, and never names another kind. */
export const PATCH_SHAPE = {
	required: ["patch", "id", "set"],
	optional: ["where", "as"],
} as const;

/**
 * Checks the action `patch` of `repository`, whose entity is `entity`: it
 * writes without reading the row, so an entity with no change key, or whose
 * rows are upgraded when they are read, cannot have it. What a class written
 * by hand does on a change is known when the application starts.
 */
export function checkPatchAction(
	repository: Decl,
	entity: Decl,
	path: Path,
	issues: SpecIssue[],
): void {
	const tenant = scopeOfRepository(repository)?.key;
	const reason = !changeKeysOf(entity).some((key) => key !== tenant)
		? `needs a key in the change list of ${entity.name}`
		: isObject(entity.spec.upgrade) &&
				Object.keys(entity.spec.upgrade).length > 0
			? `writes without reading the entity, and a row of an older version of ${entity.name} needs its "upgrade" first: use findById, change and update`
			: undefined;
	if (reason === undefined) return;
	issues.push(issue(path, "patch_unavailable", `"patch" ${reason}.`));
}

const isWrittenNull = (value: unknown): boolean =>
	value === null ||
	(isLiteralEscape(value) && (value as { literal: unknown }).literal === null);

/** Checks the `id`, `set` and `where` of a `patch` step on `repository`, when it is known; `keysOf` gives the keys of its entity. */
export function checkPatchStep(
	step: Json,
	repository: Decl | undefined,
	scope: Scope,
	keysOf: (entity: Decl) => readonly string[],
	fail: Fail,
	checkValue: (value: unknown, key: string) => void,
): void {
	const { id, set, where } = step;
	const found =
		typeof repository?.spec.entity === "string"
			? scope.decls.get(repository.spec.entity)
			: undefined;
	const entity = found?.kind === "entity" ? found : undefined;
	checkValue(id, "id");
	if (!isObject(set) || isLiteralEscape(set) || Object.keys(set).length === 0) {
		fail("invalid_step", "patch.set must map change keys to values.", "set");
	} else {
		const tenant = scopeOfRepository(repository)?.key;
		const keys =
			entity === undefined
				? []
				: changeKeysOf(entity).filter((key) => key !== tenant);
		for (const [key, value] of Object.entries(set)) {
			if (entity === undefined) break;
			if (!keys.includes(key)) {
				fail(
					"invalid_change_key",
					`"${key}" is not a key a patch of ${entity.name} may change.`,
					["set", key],
					{ name: key, among: keys },
				);
			} else if (isWrittenNull(value) && !isOptionalKey(entity, key, scope)) {
				fail(
					"invalid_step",
					`"${key}" is required in ${entity.name}, and null clears it.`,
					["set", key],
				);
			}
		}
		checkValue(set, "set");
	}
	if (where === undefined) return;
	if (!isObject(where) || isLiteralEscape(where)) {
		fail("invalid_step", "patch.where must map keys to values.", "where");
		return;
	}
	const known = entity === undefined ? [] : keysOf(entity);
	for (const key of Object.keys(where)) {
		if (entity === undefined || known.includes(key)) continue;
		fail(
			"unknown_key",
			`"${key}" is not a key of "${entity.name}".`,
			["where", key],
			{ name: key, among: known },
		);
	}
	checkValue(where, "where");
}
