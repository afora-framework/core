const listed = (value: unknown): readonly string[] =>
	Array.isArray(value)
		? value.filter((key): key is string => typeof key === "string")
		: [];

/**
 * The keys an entity stores encrypted, and those of them that may still be
 * stored in clear; nothing when it has none. They are read alike in a spec
 * and in a description.
 */
export function encryptedViewOf(entity: Readonly<Record<string, unknown>>): {
	readonly encrypted?: readonly string[];
	readonly acceptPlain?: readonly string[];
} {
	const encrypted = listed(entity.encrypted);
	const acceptPlain = listed(entity.acceptPlain);
	return {
		...(encrypted.length > 0 ? { encrypted } : {}),
		...(acceptPlain.length > 0 ? { acceptPlain } : {}),
	};
}
