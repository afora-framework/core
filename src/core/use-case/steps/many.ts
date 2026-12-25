import type { BlueprintField } from "../../blueprint/types/blueprint.interface";
import { EntityUniqueKeys } from "../../entity/abstract-entity";
import { recordNameOf } from "../../record/name";
import { keyReaderOf } from "../../repository/key-reader";
import { findState } from "../../repository/state";
import { isStepOf } from "./kind";
import { isComputedValue, isLiteralEscape, isPlain } from "./references";
import { resolvedQuery, type WhereResolver } from "./where";

type Json = Readonly<Record<string, unknown>>;
type Method = (...args: unknown[]) => unknown;

/** The steps that write many rows, and the fields of each. */
export const MANY_SHAPES = {
	patchMany: {
		required: ["patchMany", "where", "set", "limit"],
		optional: ["as"],
	},
	incrementMany: {
		required: ["incrementMany", "where", "by", "limit"],
		optional: ["as"],
	},
	deleteMany: { required: ["deleteMany", "where", "limit"], optional: ["as"] },
} as const;
export type ManyStepKind = keyof typeof MANY_SHAPES;

const KINDS = ["patchMany", "incrementMany", "deleteMany"] as const;

const isGiven = (value: unknown): boolean =>
	!isPlain(value) || isLiteralEscape(value) || isComputedValue(value);

/**
 * Checks the `where` and the `limit` of a step that writes many rows: which
 * keys pick the rows, and how many they may be, are written in the step, so
 * that whoever fills an input never chooses them.
 */
export function checkManyStep(
	kind: ManyStepKind,
	step: Json,
	repository: unknown,
	fail: (
		code: string,
		reason: string,
		path: readonly (string | number)[],
	) => void,
): void {
	const entity = findState(repository)?.entity;
	const fields = entity?.blueprint.properties as
		| Readonly<Record<string, BlueprintField>>
		| undefined;
	const { limit } = step;
	if (
		!Number.isInteger(limit) ||
		(limit as number) < 1 ||
		(limit as number) > 10_000
	) {
		fail(
			"invalid_step",
			`${kind}.limit must be written in the step: the most rows it may write, from 1 to 10000.`,
			["limit"],
		);
	}
	const check = (where: unknown, path: readonly (string | number)[]): void => {
		if (isGiven(where) || Object.keys(where as Json).length === 0) {
			fail(
				"invalid_step",
				`${kind}.where must be written in the step, with at least one condition: a reference gives the value of a key, never the keys.`,
				path,
			);
			return;
		}
		for (const [key, value] of Object.entries(where as Json)) {
			if (fields !== undefined && Object.hasOwn(fields, key)) continue;
			if (key !== "or") {
				if (entity === undefined) continue;
				fail("unknown_key", `${recordNameOf(entity)} has no key "${key}".`, [
					...path,
					key,
				]);
			} else if (Array.isArray(value)) {
				for (const [index, branch] of value.entries()) {
					check(branch, [...path, key, index]);
				}
			} else {
				fail("invalid_step", `${kind}.where.or must be a list of conditions.`, [
					...path,
					key,
				]);
			}
		}
	};
	check(step.where, ["where"]);
	const change = kind === "patchMany" ? "set" : "by";
	const written = step[change];
	for (const key of entity?.[EntityUniqueKeys] ?? []) {
		if (isPlain(written) && Object.hasOwn(written, key as string)) {
			fail(
				"invalid_change_key",
				`"${String(key)}" is unique, and ${kind} gives every row the same.`,
				[change, key as string],
			);
		}
	}
}

/** The kind of `step` when it writes many rows. */
export const manyKindOf = (step: object): ManyStepKind | undefined =>
	KINDS.find((kind) => isStepOf(step, kind));

/** Runs a step that writes many rows: how many it wrote. */
export async function runManyStep(
	kind: ManyStepKind,
	step: Json,
	dependencies: Json,
	resolver: WhereResolver,
): Promise<unknown> {
	const repository = dependencies[step[kind] as string] as Record<
		string,
		Method
	>;
	const { where, limit, set, by } = step;
	const change =
		kind === "patchMany"
			? { set: resolver.value(set) }
			: kind === "incrementMany"
				? { by: resolver.value(by) }
				: {};
	return await (repository[kind] as Method).call(repository, {
		...(resolvedQuery(keyReaderOf(repository), { where }, resolver) as object),
		...change,
		limit,
	});
}
