import { Exception } from "../../core/exception/exception";
import {
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
} from "../../core/repository/exceptions";

/** How many times a key is revoked again when another write came first. */
const REVOKE_TRIES = 5;

/** An entity of `apiKey`, as the steps revoke it. */
export interface Key {
	readonly id: unknown;
	readonly isRevoked: boolean;
	readonly scopes: readonly string[];
	revoke(): unknown;
}

export interface KeysRepository {
	findById(id: unknown): Promise<Key | undefined>;
	findMany(query: object): Promise<readonly Key[]>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(key: Key): Promise<Key>;
}

const failedWith = (
	error: unknown,
	Class: Parameters<Exception["is"]>[0],
): boolean => error instanceof Exception && error.is(Class);

/** Revokes `key`, read again with `again` when another write came first; `undefined` once it is gone. */
export async function revoked(
	key: Key,
	repository: Pick<KeysRepository, "update">,
	again: () => Promise<Key | undefined>,
	tries = REVOKE_TRIES,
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
		if (key.isRevoked || key.scopes.every((item) => kept.includes(item))) {
			continue;
		}
		try {
			await revoked(key, repository, async () => {
				const [now] = await repository.findMany({
					where: { ...made, id: key.id },
					limit: 1,
				});
				return now;
			});
		} catch (error) {
			// Deleted meanwhile, by a use case of the application.
			if (!failedWith(error, RepositoryEntityNotFound)) throw error;
		}
	}
}
