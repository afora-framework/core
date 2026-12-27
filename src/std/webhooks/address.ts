import { isPublicHost } from "../properties/public-host";
import { InvalidWebhookEndpoint } from "./exceptions";

/** The longest URL of an endpoint, as that of the property `Url`. */
const MAX_URL = 2048;

/**
 * `url` as it is requested, or `InvalidWebhookEndpoint`. The host is read as
 * the URL parser writes it, which is also what `fetch` connects to. A name is
 * not resolved.
 */
export function endpointUrlOf(
	url: string,
	allowPrivate: boolean,
	source: string,
): URL {
	const refuse = (reason: string, host?: string) =>
		new InvalidWebhookEndpoint({
			source,
			details: { reason, ...(host ? { host } : {}) },
		});
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw refuse("it is not a URL");
	}
	const { protocol, host, href } = parsed;
	if (protocol !== "https:" && !(allowPrivate && protocol === "http:")) {
		throw refuse(
			allowPrivate ? "it is not http: or https:" : "it is not https:",
			host,
		);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw refuse("it holds a user or a password", host);
	}
	if (href.length > MAX_URL) {
		throw refuse(`it is longer than ${MAX_URL} characters`, host);
	}
	if (!allowPrivate && !isPublicHost(url)) {
		throw refuse("its host is not public", host);
	}
	return parsed;
}
