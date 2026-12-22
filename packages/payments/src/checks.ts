/** Whether `value` has only printable ASCII: what a header takes as it is. */
export function isPrintableAscii(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code > 0x7e) return false;
	}
	return true;
}

/** Whether `value` has a control character, such as a line break. */
export function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

/**
 * `value` parsed, or `undefined` for one that hides where it goes: a username
 * or password, a backslash, a control character, or `http:` and `https:`
 * without their two slashes, all of which the parser forgives.
 */
function plainUrlOf(value: unknown): URL | undefined {
	if (
		typeof value !== "string" ||
		value.includes("\\") ||
		hasControlCharacter(value) ||
		(/^\s*https?:/i.test(value) && !/^https?:\/\/[^\s/]\S*$/i.test(value))
	) {
		return undefined;
	}
	try {
		const url = new URL(value);
		return url.username === "" && url.password === "" ? url : undefined;
	} catch {
		return undefined;
	}
}

const LOOPBACK: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** Whether `value` is an absolute `https:` URL, or an `http:` one of this machine, that hides nothing. */
export function isReturnUrl(value: unknown): value is string {
	const url = plainUrlOf(value);
	return (
		url?.protocol === "https:" ||
		(url?.protocol === "http:" && LOOPBACK.includes(url.hostname))
	);
}

/** What {@link isReturnUrl} asks, to say in a refusal. */
export const RETURN_URL_RULE =
	"an absolute https: URL (http: is allowed for localhost, 127.0.0.1 and [::1]) with no username or password";

/** Whether `value` is a URL a card charge may return to, the scheme of an app included. */
export function isCardReturnUrl(value: unknown): value is string {
	const url = plainUrlOf(value);
	return (
		url !== undefined &&
		url.protocol !== "javascript:" &&
		url.protocol !== "data:"
	);
}
