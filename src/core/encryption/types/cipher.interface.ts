/** What a value is encrypted for. */
export interface CipherUse {
	/** The id of the key to use, which the stored value carries in clear. */
	readonly keyId: string;
	/**
	 * What the value is bound to (its entity and its key): additional data to
	 * authenticate, not stored with it. The same bytes must be given to open it.
	 */
	readonly aad: Uint8Array;
}

/**
 * Encrypts and opens the values of the `encrypted` keys of an entity. It must
 * authenticate: `decrypt` never gives bytes that were changed, or that were
 * bound to something else.
 *
 * @experimental
 */
export interface Cipher {
	/**
	 * The id of the key new values are written with: 1 to 64 letters, digits,
	 * `_` or `-`. Throws when there is none.
	 */
	currentKeyId(): string;
	/** The bytes to store for `plain`, different at each call (a fresh nonce, kept in them). */
	encrypt(plain: Uint8Array, use: CipherUse): Promise<Uint8Array>;
	/**
	 * The bytes `encrypt` was given; `undefined` when `keyId` is not a key it
	 * has, or when `data` does not open with it. Throws only when it could not
	 * tell, as when a key service does not answer.
	 */
	decrypt(data: Uint8Array, use: CipherUse): Promise<Uint8Array | undefined>;
}

/** What {@link aesGcmCipher} takes. */
export interface AesGcmCipherOptions {
	/** The keys by id, each 32 random bytes in base64 (or base64url). */
	readonly keys: Readonly<Record<string, string>>;
	/** The id of the key new values are written with; the others only read. */
	readonly current: string;
}
