import type { Authenticator } from "../../output/types/http.interface";
import type { Principal } from "../../use-case/types/access.interface";

/** Where the keys of `apiKeyCreate` are, for {@link ApiKeys}. */
export interface ApiKeysOptions {
	/**
	 * A repository of the entity with the record plugin `apiKey`, with
	 * `findById` and without a `scope`: a key is read before the call has
	 * a tenant.
	 */
	readonly repository: object;
	/**
	 * The key of the entity that holds the tenant of an API key. Its scopes
	 * then count in that tenant only (`Principal.tenants`), and the tenant is
	 * the claim of the same name. Required when a scoped repository makes the
	 * keys.
	 */
	readonly tenant?: string;
}

/** Reads the API keys `apiKeyCreate` makes (see `apiKeysOf`). */
export interface ApiKeys {
	/**
	 * The caller a key stands for, its subject `apiKey:<Entity>:<id>`. Rejects with
	 * `Unauthenticated` for one that is unknown, revoked or expired.
	 */
	verify(key: string): Promise<Principal>;
	/**
	 * An authenticator that reads the key from the `authorization` header
	 * (`Bearer <key>`) or from `header`. No key is an anonymous caller.
	 * `otherwise` gets a request whose credentials do not have the form of an
	 * API key, such as `jwtOf(...).authenticator()`.
	 */
	authenticator(options?: {
		readonly header?: string;
		readonly otherwise?: Authenticator;
	}): Authenticator;
}
