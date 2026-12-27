/**
 * Whether the host of a URL, as text, may be on the public network: what
 * `Url.with({ hosts: "public" })` checks. It reads the host as the URL parser
 * does, so every way of writing an address is the same address, and never
 * resolves a name.
 */

/**
 * The IPv4 addresses that are not public, dotted: "this network" (0/8), private
 * (10/8, 172.16/12, 192.168/16), loopback (127/8), multicast and reserved
 * (224/4, 240/4), carrier-grade NAT (100.64/10), link-local, where clouds serve
 * metadata (169.254/16), protocol assignments (192.0.0/24), 6to4 relays
 * (192.88.99/24), benchmarking (198.18/15) and documentation (192.0.2/24,
 * 198.51.100/24, 203.0.113/24).
 */
const PRIVATE_IPV4 =
	/^((0|10|127|22[4-9]|2[34]\d|25[0-5])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.(0\.[02]\.|88\.99\.|168\.)|198\.(1[89]|51\.100)\.|203\.0\.113\.)/;

/**
 * The names that the text alone shows are not public: those under `localhost`,
 * `localdomain`, `local`, `internal`, `home.arpa` and `service.arpa`, kept for
 * private or local use, and under `svc`, `lan` and `corp`, which are no public
 * domains and which clusters and local networks use.
 */
const PRIVATE_NAME =
	/(\.(internal|local(host|domain)?|svc|lan|corp)|(^|\.)(home|service)\.arpa)$/;

/** Whether the 32 bits of an IPv4 address are those of a public one. */
const isPublicIpv4 = (high: number, low: number): boolean =>
	!PRIVATE_IPV4.test(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);

/** The eight groups of an IPv6 address as the URL parser writes it, without brackets. */
function groupsOf(address: string): number[] {
	const [head = "", tail] = address.split("::");
	const read = (part: string) =>
		part === ""
			? []
			: part.split(":").map((group) => Number.parseInt(group, 16));
	const start = read(head);
	if (tail === undefined) return start;
	const end = read(tail);
	return [...start, ...Array(8 - start.length - end.length).fill(0), ...end];
}

/**
 * Only global unicast (`2000::/3`) is public, and there neither the protocol
 * assignments (Teredo among them) nor documentation. An address that carries
 * an IPv4 one (mapped, translated, NAT64, 6to4, ISATAP) is as public as it.
 */
function isPublicIpv6(groups: readonly number[]): boolean {
	const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = groups;
	if (a === 0 && b === 0 && c === 0 && d === 0) {
		// ::ffff:a.b.c.d (mapped) and ::ffff:0:a.b.c.d (translated).
		const mapped = (e === 0 && f === 0xffff) || (e === 0xffff && f === 0);
		return mapped && isPublicIpv4(g, h);
	}
	// NAT64, with its well-known prefix 64:ff9b::/96.
	if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) {
		return isPublicIpv4(g, h);
	}
	if (a < 0x2000 || a > 0x3fff) return false;
	if (a === 0x2001 && (b < 0x200 || b === 0xdb8)) return false;
	if (a === 0x3fff && b < 0x1000) return false;
	if (a === 0x2002) return isPublicIpv4(b, c);
	if ((e === 0 || e === 0x200) && f === 0x5efe) return isPublicIpv4(g, h);
	return true;
}

/**
 * Whether the host of `url` is written as a public one. A URL without a host
 * (`mailto:`, `urn:`) is not: there is none to tell.
 */
export function isPublicHost(url: string): boolean {
	// The URL parser reads a backslash there as the start of the path; other
	// clients read it as part of the host.
	if (/^[^?#]*\\/.test(url)) return false;
	let host: string;
	try {
		host = new URL(url).hostname;
		if (host === "") return false;
		// The host of a scheme such as `postgres:` is kept as written: read it
		// as that of a web address, which is what normalizes it.
		host = new URL(`http://${host}`).hostname;
	} catch {
		return false;
	}
	if (host.startsWith("[")) return isPublicIpv6(groupsOf(host.slice(1, -1)));
	const bare = host.replace(/\.+$/, "");
	// The parser does not read an address before two dots as one: read again
	// without them.
	if (bare !== host) {
		if (bare === "") return false;
		try {
			host = new URL(`http://${bare}`).hostname;
		} catch {
			return false;
		}
	}
	// Connection strings list several hosts with commas, any of them private.
	if (host.includes(",")) return false;
	if (/^[\d.]+$/.test(host)) return !PRIVATE_IPV4.test(host);
	// A name with no dot (`localhost`, `intranet`) is one of a local network.
	return host.includes(".") && !PRIVATE_NAME.test(host);
}
