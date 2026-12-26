import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";

/**
 * A blueprint key of an entity takes the name of a key of its identity (`id`,
 * `createdAt`, `updatedAt`, `deletedAt`) or of a member of the entity;
 * `source` is the entity name.
 */
export const ReservedEntityKey = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "ReservedEntityKey",
	message: ({ key }: { readonly key: string }, source) =>
		`"${key}" is a key or a member of every entity and cannot be a key of the blueprint of "${source}".`,
});

/**
 * A key of the identity of an entity is changed by `set`, or listed in
 * `change`; the entity keeps it. `source` is the entity name.
 */
export const ImmutableEntityKey = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "ImmutableEntityKey",
	message: ({ key }: { readonly key: string }, source) =>
		`"${key}" of entity "${source}" cannot be changed.`,
});

/** A destroyed entity is changed, or destroyed again; `source` is the entity name. */
export const DeletedEntity = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "DeletedEntity",
	message: ({ id }: { readonly id: string | number }, source) =>
		`Entity "${source}" of id "${id}" was destroyed and cannot change.`,
});

/**
 * The `expires` option of an entity is invalid: `at` names no date key of its
 * blueprint, `after` is not a duration of positive numbers, or the entity
 * builder has no `expiresAt` field; `source` is the entity name.
 */
export const InvalidEntityExpiry = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidEntityExpiry",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid expires of entity "${source}": ${reason}`,
});

/**
 * The schema evolution options of an entity are invalid: `schemaVersion` is
 * not a positive integer, a step of `upgrade` is not a function or reaches a
 * version outside `2..schemaVersion`, or `previousNames` holds something
 * that cannot name a record, or its own name; `source` is the entity name.
 */
export const InvalidEntitySchemaVersion = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidEntitySchemaVersion",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid schema evolution options of entity "${source}": ${reason}`,
});

/**
 * `idOf` was given something other than a required property, or a
 * `generate` that is not a function; or the `id` option of `entityOf` is not
 * a strategy made by `idOf`. `source` is `idOf` or the entity name.
 */
export const InvalidIdStrategy = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidIdStrategy",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid id strategy of "${source}": ${reason}`,
});

/**
 * A sequence is invalid: `sequenceOf` was given something other than
 * `{ per?: key }`, or the entity holding it has no key `per` to count by, or
 * lets it change. `source` is `sequenceOf` or the entity name.
 */
export const InvalidSequence = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidSequence",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid sequence of "${source}": ${reason}`,
});

/**
 * The blueprint of an entity holds a file (`fileOf`), at `details.path`: an
 * entity is stored, and a file is not. Store where the file went (a URL, a
 * key of the storage) instead. `source` is the entity name.
 */
export const EntityHoldsFile = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "EntityHoldsFile",
	message: ({ path }: { readonly path: readonly string[] }, source) =>
		`"${path.join(".")}" of entity "${source}" holds a file, which an entity cannot store: store where the file went (a URL, a storage key) instead.`,
});

/**
 * What the `from` of an event gives does not fit its `payload`, as the event
 * is emitted; `source` is the name of the event, `key` and `errors` are those
 * of the first issue, and `issues` has all of them (not enumerable).
 */
export const InvalidEventPayload = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidEventPayload",
	message: (
		{
			key,
			errors,
		}: {
			readonly key: string;
			readonly errors: readonly string[];
			readonly issues: readonly Issue[];
		},
		source,
	) =>
		`Invalid payload of event "${source}"${key ? `, at "${key}"` : ""}: ${errors.join("; ")}`,
});

/**
 * An entity cannot encrypt a key of its option `encrypted`: it has no such
 * key, or the key is one a store has to read (unique, assigned by afora, an
 * entity). `source` is the entity name.
 */
export const InvalidEncryptedKey = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidEncryptedKey",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid encrypted keys of "${source}": ${reason}`,
});
