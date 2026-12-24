import { Exception } from "../../core/exception/exception";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
} from "../../core/repository/exceptions";

/** How many times a row is written again when another write came first and it cannot be held. */
export const WRITE_TRIES = 50;
/** The longest wait before one of them, in milliseconds: at random, so that it falls out of step with the writers. */
const WRITE_WAIT = 10;

/** An entity of `apiKey`, as the steps revoke it. */
export interface Key {
	readonly id: unknown;
	readonly isRevoked: boolean;
	readonly isDeleted: boolean;
	readonly scopes: readonly string[];
	revoke(): unknown;
}

export interface KeysRepository {
	findById(
		id: unknown,
		options?: { readonly lock?: boolean },
	): Promise<Key | undefined>;
	findMany(query: object): Promise<readonly Key[]>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(key: Key): Promise<Key>;
}

const failedWith = (
	error: unknown,
	Class: Parameters<Exception["is"]>[0],
): boolean => error instanceof Exception && error.is(Class);

/**
 * What reads the row `id` again once another write came first, held where the
 * command has a transaction and its provider locks: no other write comes first
 * again. Elsewhere `read`, after a wait.
 */
export function heldAgain<Row>(
	id: unknown,
	repository: {
		findById?(
			id: unknown,
			options?: { readonly lock?: boolean },
		): Promise<Row | undefined>;
	},
	read: () => Promise<Row | undefined>,
): () => Promise<Row | undefined> {
	const { findById } = repository;
	// The keys and the members of a team need no findById.
	let holds = typeof findById === "function";
	return async () => {
		if (holds) {
			try {
				return await findById?.call(repository, id, { lock: true });
			} catch (error) {
				if (
					!failedWith(error, InvalidRepositoryQuery) &&
					!failedWith(error, InvalidRepositoryDeclaration)
				) {
					throw error;
				}
				holds = false;
			}
		}
		await new Promise<void>((resolve) =>
			setTimeout(resolve, Math.random() * WRITE_WAIT),
		);
		return read();
	};
}

/** Revokes `key`, read again with `again` when another write came first; `undefined` once it is gone. */
export async function revoked(
	key: Key,
	repository: Pick<KeysRepository, "update">,
	again: () => Promise<Key | undefined>,
	tries = WRITE_TRIES,
): Promise<Key | undefined> {
	if (key.isRevoked) return key;
	key.revoke();
	try {
		return await repository.update(key);
	} catch (error) {
		if (tries <= 1 || !failedWith(error, RepositoryConcurrencyConflict)) {
			throw error;
		}
		const now = await again();
		return now && revoked(now, repository, again, tries - 1);
	}
}

/**
 * Revokes the keys of `repository` that `makers`, the forms of the id of one
 * account, made and that hold a scope out of `kept`. All of them are read: the
 * repository is that of one team.
 */
export async function revokeKeysOf(
	repository: KeysRepository,
	makers: readonly string[],
	kept: readonly string[],
): Promise<void> {
	const made = { createdBy: { in: [...new Set(makers)] } };
	for (const key of await repository.findMany({ where: made })) {
		// One that is deleted works no more, and cannot be changed.
		if (
			key.isDeleted ||
			key.isRevoked ||
			key.scopes.every((item) => kept.includes(item))
		) {
			continue;
		}
		try {
			await revoked(
				key,
				repository,
				heldAgain(key.id, repository, async () => {
					const [now] = await repository.findMany({
						where: { ...made, id: key.id },
						limit: 1,
					});
					return now?.isDeleted ? undefined : now;
				}),
			);
		} catch (error) {
			// Deleted meanwhile, by a use case of the application.
			if (!failedWith(error, RepositoryEntityNotFound)) throw error;
		}
	}
}
