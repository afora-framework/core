/** A URL scheme with its colon, as `Url.with({ protocols })` takes it. */
const PROTOCOL = /^[a-z][a-z0-9+.-]*:$/i;

/**
 * What is wrong with the value `with` gives to `protocols` or `hosts`, the
 * options of `url`; `undefined` when it is valid, or the key is another one.
 */
export function urlOptionProblem(
	key: string,
	value: unknown,
): string | undefined {
	if (
		key === "protocols" &&
		!(
			Array.isArray(value) &&
			value.length > 0 &&
			value.every((item) => typeof item === "string" && PROTOCOL.test(item))
		)
	) {
		return '"protocols" is a list of protocols, each with its colon: ["https:"].';
	}
	if (key === "hosts" && value !== "public") return '"hosts" must be "public".';
	return undefined;
}

/**
 * How the generated blueprint calls the property `type` with the options
 * `with`: `ctx.url.with` for those of a URL, which `ctx.url(options)` is not
 * typed to take.
 */
export function contextCallOf(type: string, options: unknown): string {
	const own =
		type === "url" &&
		typeof options === "object" &&
		options !== null &&
		("protocols" in options || "hosts" in options);
	return own ? `ctx.${type}.with` : `ctx.${type}`;
}
