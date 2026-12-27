import { isOptionalField } from "../../blueprint/is-optional";
import type { BlueprintField } from "../../blueprint/types/blueprint.interface";
import { recordNameOf } from "../../record/name";
import { keyReaderOf } from "../../repository/key-reader";
import { isPatchKey } from "../../repository/patch";
import { findState } from "../../repository/state";
import { isLiteralEscape, isPlain } from "./references";
import { resolvedCondition, type WhereResolver } from "./where";

type Json = Readonly<Record<string, unknown>>;
type Method = (...args: unknown[]) => unknown;

/** The fields of a `patch` step. Its `where` is a field, and never names another kind. */
export const PATCH_SHAPE = {
	required: ["patch", "id", "set"],
	optional: ["where", "as"],
} as const;

const isWrittenNull = (value: unknown): boolean =>
	value === null || (isLiteralEscape(value) && value.literal === null);

/**
 * Checks what a `patch` step stores and asks for, on the repository it names:
 * `set` maps change keys to values, and `where` keys of the entity.
 */
export function checkPatchStep(
	step: Json,
	repository: unknown,
	fail: (code: string, reason: string, path: readonly string[]) => void,
	kind = "patch",
): void {
	const state = findState(repository);
	const entity = state?.entity;
	const name = entity === undefined ? "the entity" : recordNameOf(entity);
	const fields = (entity?.blueprint.properties ?? {}) as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const { set, where } = step;
	if (!isPlain(set) || isLiteralEscape(set) || Object.keys(set).length === 0) {
		fail("invalid_step", `${kind}.set must map change keys to values.`, [
			"set",
		]);
		return;
	}
	for (const [key, value] of Object.entries(set)) {
		if (entity === undefined) break;
		if (!isPatchKey(entity, key, state?.scope?.key)) {
			fail(
				"invalid_change_key",
				`"${key}" is not a key a patch of ${name} may change.`,
				["set", key],
			);
		}
		if (isWrittenNull(value) && !isOptionalField(fields[key] as never)) {
			fail("invalid_step", `"${key}" is required, and null clears it.`, [
				"set",
				key,
			]);
		}
	}
	if (where === undefined) return;
	if (!isPlain(where) || isLiteralEscape(where)) {
		fail("invalid_step", "patch.where must map keys to values.", ["where"]);
		return;
	}
	for (const key of Object.keys(where)) {
		if (entity !== undefined && !Object.hasOwn(fields, key)) {
			fail("unknown_key", `${name} has no key "${key}".`, ["where", key]);
		}
	}
}

/**
 * The `where` of a `patch` step, resolved. Only a `null` written in the step
 * asks for a key with no value: a reference that gives none matches no
 * entity, so that a value left out never widens what the step writes.
 */
function conditionOf(
	where: Json,
	repository: unknown,
	resolver: WhereResolver,
): Record<string, unknown> {
	const reader = keyReaderOf(repository);
	return Object.fromEntries(
		Object.entries(where).map(([key, raw]) => {
			if (isWrittenNull(raw)) return [key, null];
			const resolved =
				reader === undefined
					? resolver.value(raw)
					: resolvedCondition(reader, key, raw, resolver);
			const none =
				resolved === undefined ||
				resolved === null ||
				(isPlain(raw) &&
					Object.hasOwn(raw, "in") &&
					((resolved as { in?: unknown }).in ?? undefined) === undefined);
			return [key, none ? { in: [] } : resolved];
		}),
	);
}

/** Runs a `patch` step: the entity as stored, or `undefined` when none matched. */
export async function runPatchStep(
	step: Json,
	dependencies: Json,
	resolver: WhereResolver,
): Promise<unknown> {
	const repository = dependencies[step.patch as string] as Record<
		string,
		Method
	>;
	const { value } = resolver;
	const id = value(step.id);
	// As a read by an id that is not there.
	if (id === undefined || id === null) return undefined;
	return await (repository.patch as Method).call(
		repository,
		id,
		value(step.set),
		step.where === undefined
			? undefined
			: { where: conditionOf(step.where as Json, repository, resolver) },
	);
}
