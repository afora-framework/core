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

/** Whether `value` is an absolute `https:` URL, or an `http:` one of `localhost`, with no username or password. */
export function isReturnUrl(value: unknown): value is string {
	// The parser forgives spaces and missing slashes: what is given must have none of it.
	if (
		typeof value !== "string" ||
		!/^https?:\/\/[^\s\\]+$/i.test(value) ||
		hasControlCharacter(value)
	) {
		return false;
	}
	try {
		const url = new URL(value);
		if (url.username !== "" || url.password !== "") return false;
		return url.protocol === "https:" || url.hostname === "localhost";
	} catch {
		return false;
	}
}

/** What {@link isReturnUrl} asks, to say in a refusal. */
export const RETURN_URL_RULE =
	"an absolute https: URL (http://localhost is allowed) with no username or password";
