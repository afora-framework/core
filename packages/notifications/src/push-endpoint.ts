/**
 * Where a push message may be sent. The endpoint of a subscription is given by
 * a browser, so by a user: it is held to the hosts of the push services, so
 * that no request of the server goes where the user says.
 */
import { InvalidNotification } from "./exceptions";

/** The hosts of the push services of the browsers. `*.` is any name under one. */
export const PUSH_HOSTS: readonly string[] = Object.freeze([
	"fcm.googleapis.com",
	"*.push.services.mozilla.com",
	"*.notify.windows.com",
	"web.push.apple.com",
	"*.push.apple.com",
]);

/** A host, or `*.` and a domain of two labels or more. */
const PATTERN = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+$/;

/** {@link PUSH_HOSTS} and those of the application. */
export function pushHostsOf(added: readonly string[] = []): readonly string[] {
	const more = added.map((host) => host.toLowerCase());
	for (const host of more) {
		if (!PATTERN.test(host)) {
			throw new InvalidNotification({
				source: "pushHostsOf",
				details: {
					reason: `"${host}" is not a host of a push service: give a name, or "*." and a domain.`,
				},
			});
		}
	}
	return Object.freeze([...PUSH_HOSTS, ...more]);
}

/**
 * The URL to request for `endpoint`, or `undefined` when it may not be: not
 * `https`, with a user, on another port, or on a host out of `hosts`. A name
 * with a trailing dot matches none. Request what this answers, not the string.
 */
export function pushUrlOf(
	endpoint: string,
	hosts: readonly string[],
): URL | undefined {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return undefined;
	}
	const { protocol, username, password, port, hostname } = url;
	if (protocol !== "https:" || username || password || port) return undefined;
	const listed = hosts.some((host) =>
		host.startsWith("*.")
			? hostname.length > host.length - 1 && hostname.endsWith(host.slice(1))
			: hostname === host,
	);
	return listed ? url : undefined;
}
