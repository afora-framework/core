import { fieldOf } from "../blueprint/callable";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isEncryptedKey } from "../entity/encrypted";
import { isEntityClass } from "../entity/entity";
import { recordNameOf } from "../record/name";
import { sensitivePathOf } from "../record/sensitive";
import { isRepository } from "../repository/repository";
import { inspectRepository } from "../repository/state";
import type { AnyRepositoryEntity } from "../repository/types/repository.interface";
import { isPlain } from "./steps/references";
import type {
	UseCaseKeyRead,
	UseCasePluginRequirements,
	UseCaseStoredKeys,
	UseCaseTargetInfo,
} from "./types/plugin.interface";

type Options = Readonly<Record<string, unknown>>;

const isName = (value: unknown): value is string =>
	typeof value === "string" && value !== "";

const isKeyRead = (value: unknown): value is UseCaseKeyRead =>
	isName(value) ||
	(isPlain(value) &&
		isName(value.option) &&
		(value.or === undefined || isName(value.or)) &&
		Object.keys(value).every((key) => key === "option" || key === "or"));

/** `value`, the `reads` or `copies` of a plugin, frozen; `undefined` when it is not lists of keys by where they are. */
export function storedKeysOf(value: unknown): UseCaseStoredKeys | undefined {
	if (!isPlain(value)) return undefined;
	const entries = Object.entries(value);
	if (
		!entries.every(
			([at, keys]) =>
				at.split(".").every(isName) &&
				Array.isArray(keys) &&
				keys.every(isKeyRead),
		)
	) {
		return undefined;
	}
	return Object.freeze(
		Object.fromEntries(
			entries.map(([at, keys]) => [
				at,
				Object.freeze(
					(keys as readonly UseCaseKeyRead[]).map((key) =>
						typeof key === "string" ? key : Object.freeze({ ...key }),
					),
				),
			]),
		),
	);
}

/** The entity `key` of `entity` holds, alone or in a list. */
function heldBy(
	entity: AnyRepositoryEntity,
	key: string,
): AnyRepositoryEntity | undefined {
	const { [key]: held } = entity.blueprint.properties;
	if (held === undefined) return undefined;
	const field = fieldOf(held as BlueprintField);
	const record = recordFieldOf(isBlueprintList(field) ? field.item : field);
	return isEntityClass(record?.record)
		? (record.record as unknown as AnyRepositoryEntity)
		: undefined;
}

/** The entity at `at`: that of the repository, or of the option of its name, then through the keys that hold one. */
function entityAt(
	target: UseCaseTargetInfo,
	options: Options,
	at: string,
): AnyRepositoryEntity | undefined {
	const [first = "", ...keys] = at.split(".");
	const given = options[first];
	let entity =
		first === "repository"
			? target.entity
			: isRepository(given)
				? inspectRepository(given)?.entity
				: undefined;
	for (const key of keys) entity = entity && heldBy(entity, key);
	return entity;
}

/** The keys `read` names, with what names them: none for an option left out or malformed, which `compile` tells. */
function namedBy(
	read: UseCaseKeyRead,
	options: Options,
	at: string,
): readonly (readonly [key: string, by: string])[] {
	if (typeof read === "string") {
		return [[read, at === "repository" ? "the key" : `the key of ${at}`]];
	}
	const path = read.option.split(".");
	const last = path.pop() as string;
	let holders: unknown[] = [options];
	for (const segment of path) {
		holders = holders.flatMap((held) =>
			isPlain(held) ? (held[segment] as unknown) : [],
		);
	}
	return holders.flatMap((held) => {
		const key = isPlain(held) ? (held[last] ?? read.or) : undefined;
		return typeof key === "string" ? [[key, read.option] as const] : [];
	});
}

/**
 * Throws `UseCaseUnavailable` when a key that `requires.reads` names is
 * encrypted, as the store cannot match, order or add to it, and when one that
 * `requires.copies` names is sensitive or encrypted, or holds something that
 * is, as the copy is neither.
 */
export function assertStoredKeys(
	target: UseCaseTargetInfo,
	options: Options,
	{ reads = {}, copies = {} }: UseCasePluginRequirements,
): void {
	const each = (
		stored: UseCaseStoredKeys,
		check: (entity: AnyRepositoryEntity, key: string, by: string) => void,
	): void => {
		for (const [at, keys] of Object.entries(stored)) {
			const entity = entityAt(target, options, at);
			if (entity === undefined) continue;
			for (const read of keys) {
				for (const [key, by] of namedBy(read, options, at)) {
					check(entity, key, by);
				}
			}
		}
	};
	each(reads, (entity, key, by) => {
		if (!isEncryptedKey(entity, key)) return;
		target.unavailable(`${by} "${key}" is encrypted: the store cannot read it`);
	});
	each(copies, (entity, key) => {
		// What is encrypted is sensitive too, and the key may hold it further in.
		const path = sensitivePathOf(entity as unknown as AnyBlueprint, [key]);
		if (path === undefined) return;
		target.unavailable(
			`"${path}" of ${recordNameOf(entity)} is ${isEncryptedKey(entity, path) ? "encrypted" : "sensitive"}, and what it gives or stores would hold a copy in clear`,
		);
	});
}
