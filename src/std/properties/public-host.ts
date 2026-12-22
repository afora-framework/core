/**
 * Whether the host of a URL, as text, may be on the public network: what
 * `Url.with({ hosts: "public" })` checks. It reads the host as the URL parser
 * does, so every way of writing an address is the same address, and never
 * resolves a name.
 */

/** The IPv4 ranges that are not public, as the first address and the bits of the prefix. */
const IPV4_RANGES: readonly (readonly [string, number])[] = [
	["0.0.0.0", 8], // "this network"
	["10.0.0.0", 8], // private
	["100.64.0.0", 10], // shared by carrier-grade NAT
	["127.0.0.0", 8], // loopback
	["169.254.0.0", 16], // link-local, where clouds serve metadata
	["172.16.0.0", 12], // private
	["192.0.0.0", 24], // protocol assignments
	["192.0.2.0", 24], // documentation
	["192.88.99.0", 24], // 6to4 relays
	["192.168.0.0", 16], // private
	["198.18.0.0", 15], // benchmarking
	["198.51.100.0", 24], // documentation
	["203.0.113.0", 24], // documentation
	["224.0.0.0", 4], // multicast
	["240.0.0.0", 4], // reserved and broadcast
];

const IPV4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/;

/** The 32 bits of a dotted IPv4 address. */
const numberOf = (address: string): number =>
	address.split(".").reduce((all, part) => all * 256 + Number(part), 0);

function isPublicIpv4(address: number): boolean {
	return !IPV4_RANGES.some(([first, bits]) => {
		const size = 2 ** (32 - bits);
		return Math.floor(address / size) === Math.floor(numberOf(first) / size);
	});
}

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
	const embedded = g * 0x10000 + h;
	if (a === 0 && b === 0 && c === 0 && d === 0) {
		// ::ffff:a.b.c.d (mapped) and ::ffff:0:a.b.c.d (translated).
		const mapped = (e === 0 && f === 0xffff) || (e === 0xffff && f === 0);
		return mapped && isPublicIpv4(embedded);
	}
	// NAT64, with its well-known prefix 64:ff9b::/96.
	if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) {
		return isPublicIpv4(embedded);
	}
	if (a < 0x2000 || a > 0x3fff) return false;
	if (a === 0x2001 && (b < 0x200 || b === 0xdb8)) return false;
	if (a === 0x3fff && b < 0x1000) return false;
	if (a === 0x2002) return isPublicIpv4(b * 0x10000 + c);
	if ((e === 0 || e === 0x200) && f === 0x5efe) return isPublicIpv4(embedded);
	return true;
}

/**
 * Whether the host of `url` is written as a public one. A URL without a host
 * (`mailto:`, `urn:`) is not: there is none to tell.
 */
export function isPublicHost(url: string): boolean {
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
	host = host.replace(/\.+$/, "");
	if (IPV4.test(host)) return isPublicIpv4(numberOf(host));
	return host !== "" && host !== "localhost" && !host.endsWith(".localhost");
}
