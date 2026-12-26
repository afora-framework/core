import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/** An entity has `encrypted` keys and there is no key to encrypt them with. */
export const EncryptionKeyRequired = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "EncryptionKeyRequired",
	message:
		'No encryption key is available. Set AFORA_ENCRYPTION_KEYS to "id:key", the key being 32 random bytes in base64 (openssl rand -base64 32), or give a cipher: the runtime of the application, or configure({ cipher: aesGcmCipher({ keys, current }) }).',
});

/** The encryption keys, or the cipher, are not usable. The reason never holds a key. */
export const InvalidEncryptionKeys = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "InvalidEncryptionKeys",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid encryption keys of "${source}": ${reason}`,
});

/** A value could not be encrypted, so nothing was stored. `source` is the entity name. */
export const ValueNotEncrypted = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "ValueNotEncrypted",
	message: (
		{ key, reason }: { readonly key: string; readonly reason: string },
		source,
	) => `"${key}" of ${source} was not encrypted, and not stored: ${reason}`,
});

/**
 * A stored value of an `encrypted` key was not opened: in clear, changed,
 * moved from another key, or of an encryption key that is gone. `source` is
 * the entity name.
 */
export const EncryptedValueUnreadable = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "EncryptedValueUnreadable",
	message: (
		{ key, reason }: { readonly key: string; readonly reason: string },
		source,
	) => `The stored "${key}" of ${source} cannot be read: ${reason}`,
});

/** The cipher failed, as when a key service does not answer: the value may be good. */
export const CipherFailed = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "CipherFailed",
	message: ({
		operation,
		error,
	}: {
		readonly operation: "encrypt" | "decrypt";
		readonly error: string;
	}) =>
		`The cipher failed to ${operation} (${error}). Its message is left out, as it may hold what it was given.`,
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
