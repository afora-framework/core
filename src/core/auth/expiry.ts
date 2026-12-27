/** When the credentials of a principal end, in epoch milliseconds, by principal. */
const ends = new WeakMap<object, number>();

/** Keeps when the credentials `principal` was read from end. @internal */
export function setExpiry<Caller extends object>(
	principal: Caller,
	at: number | undefined,
): Caller {
	if (at !== undefined && Number.isFinite(at)) ends.set(principal, at);
	return principal;
}

/**
 * When the credentials `principal` was read from end, in epoch milliseconds;
 * `undefined` when they do not, or when an authenticator written by hand read
 * them. For what outlasts the request, such as a stream. @internal
 */
export const expiryOf = (principal: object): number | undefined =>
	ends.get(principal);
