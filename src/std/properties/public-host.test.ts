import { describe, expect, test } from "bun:test";
import { optionalOf } from "../../core/blueprint/optional";
import { InvalidPropertyValue } from "../../core/property/exceptions";
import { propertyLineageOf } from "../../core/property/lineage";
import { blueprintOf } from "../blueprint";
import { Url } from "./contact";
import { InvalidUrlOptions } from "./exceptions";

const Public = Url.with({ hosts: "public" });

const codeOf = (value: string) => Public.safeParse(value).issues?.[0]?.code;

const rejects = (...urls: string[]) => {
	for (const url of urls)
		expect([url, codeOf(url)]).toEqual([url, "private_host"]);
};

const accepts = (...urls: string[]) => {
	for (const url of urls) expect([url, codeOf(url)]).toEqual([url, undefined]);
};

describe('Url.with({ hosts: "public" })', () => {
	test("accepts public names and addresses (#275)", () => {
		accepts(
			"https://example.com",
			"https://example.com./hook",
			"https://localhost.example.com",
			"https://notlocalhost.com",
			"http://8.8.8.8",
			"http://100.63.255.255",
			"http://100.128.0.0",
			"http://172.15.0.1",
			"http://172.32.0.1",
			"http://[2606:4700:4700::1111]",
			"http://[::ffff:8.8.8.8]",
			"http://[64:ff9b::808:808]",
			"http://[2002:808:808::1]",
			"postgres://db.example.com/app",
			"http://127.0.0.1@example.com/",
		);
	});

	test("rejects a backslash before the query, which clients read differently (#275)", () => {
		rejects(
			"http://example.com\\@127.0.0.1/",
			"http://127.0.0.1\\@example.com/",
			"http://example.com/a\\b",
			"postgres://example.com\\@127.0.0.1/db",
		);
		accepts("https://example.com/?q=a\\b", "https://example.com/#a\\b");
	});

	test("rejects a list of hosts separated by commas (#275)", () => {
		rejects(
			"mongodb://db.example.com,127.0.0.1/app",
			"mongodb://user:pass@db.example.com,localhost/app",
			"postgres://db.example.com%2C10.0.0.1/app",
		);
		accepts("https://example.com/a,b?c=1,2", "https://a,b@example.com/");
	});

	test("reads again an address written before two dots (#275)", () => {
		rejects(
			"http://0x7f000001..",
			"http://2130706433..",
			"http://127.1..",
			"http://0177.0.0.1...",
			"postgres://0x7f000001../db",
		);
		accepts("http://example.com..");
	});

	test("rejects localhost in any way of writing it (#275)", () => {
		rejects(
			"http://localhost",
			"http://LocalHost:3000/x",
			"http://localhost.",
			"http://localhost..",
			"http://api.localhost",
			"http://a.b.LOCALHOST./",
			"http://%6c%6f%63%61%6c%68%6f%73%74/",
			"http://ｌｏｃａｌｈｏｓｔ/",
			"http://user:pass@localhost/",
			"postgres://localhost/db",
			"postgres://LOCALHOST/db",
		);
	});

	test("rejects a name kept for private or local use, or with no dot (#275)", () => {
		rejects(
			"http://intranet/",
			"http://intranet./",
			"http://metadata/latest",
			"postgres://db/app",
			"http://metadata.google.internal/",
			"http://foo.INTERNAL./",
			"http://printer.local/",
			"http://a.b.local../",
			"http://localhost.localdomain/",
			"http://db.LOCALDOMAIN./",
			"http://home.arpa/",
			"http://nas.home.arpa/",
			"http://default.service.arpa/",
			"http://app.default.svc/",
			"http://nas.LAN./",
			"http://db.corp/",
		);
		accepts(
			"http://internal.example.com",
			"http://local.example.com",
			"http://mylocal.com",
			"http://localdomain.example.com",
			"http://foo.mylocaldomain",
			"http://example.internal.com",
			"http://foo.myinternal",
			"http://myhome.arpa",
			"http://home.arpa.example.com",
			"http://svc.example.com",
			"http://lan.example.com",
			"http://corp.example.com",
			"http://example.mycorp",
		);
	});

	test("rejects IPv4 loopback, private and link-local in decimal, hex, octal and short forms (#275)", () => {
		rejects(
			"http://127.0.0.1",
			"http://2130706433",
			"http://0x7f000001",
			"http://0x7f.0.0.1",
			"http://017700000001",
			"http://0177.0.0.1",
			"http://127.1",
			"http://127.0.1",
			"http://127.0.0.1.",
			"http://%31%32%37.0.0.1",
			"http://１２７.0.0.1",
			"http://127。0。0。1",
			"http://example.com@127.0.0.1/",
			"http://127.0.0.1\\@example.com/",
			"http:127.0.0.1",
			"https:\\\\127.0.0.1",
			"postgres://0x7f000001/db",
			"postgres://%31%32%37.0.0.1/db",
			"http://10.0.0.1",
			"http://172.16.0.1",
			"http://172.31.255.255",
			"http://192.168.1.1",
			"http://169.254.169.254/latest",
			"http://0.0.0.0",
			"http://0",
			"http://0.1.2.3",
			"http://100.64.0.1",
			"http://100.127.255.255",
		);
	});

	test("draws the IPv4 ranges at their edges (#275)", () => {
		rejects(
			"http://10.255.255.255",
			"http://127.255.255.255",
			"http://169.254.0.0",
			"http://172.31.0.0",
			"http://192.0.0.255",
			"http://192.168.0.0",
			"http://198.19.255.255",
			"http://224.0.0.0",
			"http://249.0.0.1",
			"http://250.0.0.1",
		);
		accepts(
			"http://1.0.0.0",
			"http://9.255.255.255",
			"http://11.0.0.0",
			"http://126.255.255.255",
			"http://128.0.0.0",
			"http://169.253.0.1",
			"http://169.255.0.1",
			"http://192.0.1.1",
			"http://192.0.3.1",
			"http://192.169.0.0",
			"http://198.17.255.255",
			"http://198.20.0.0",
			"http://198.51.101.1",
			"http://203.0.114.1",
			"http://223.255.255.255",
		);
	});

	test("rejects multicast, reserved and documentation IPv4 (#275)", () => {
		rejects(
			"http://224.0.0.1",
			"http://239.255.255.255",
			"http://240.0.0.1",
			"http://255.255.255.255",
			"http://192.0.0.1",
			"http://192.0.2.1",
			"http://198.18.0.1",
			"http://198.51.100.1",
			"http://203.0.113.1",
			"http://192.88.99.1",
		);
	});

	test("rejects IPv6 that is not global unicast (#275)", () => {
		rejects(
			"http://[::1]",
			"http://[0:0:0:0:0:0:0:1]",
			"http://[::]",
			"http://[fe80::1]",
			"http://[FC00::1]",
			"http://[fd12:3456::1]",
			"http://[fec0::1]",
			"http://[ff02::1]",
			"http://[100::1]",
			"http://[2001:db8::1]",
			"http://[3fff::1]",
			"http://[2001::1]",
			"http://[2001:2::1]",
			"postgres://[::1]/db",
		);
	});

	test("rejects an IPv6 that carries a private IPv4: mapped, compatible, NAT64, 6to4, ISATAP (#275)", () => {
		rejects(
			"http://[::ffff:127.0.0.1]",
			"http://[::ffff:7f00:1]",
			"http://[0:0:0:0:0:ffff:a9fe:a9fe]",
			"http://[::ffff:0:10.0.0.1]",
			"http://[::127.0.0.1]",
			"http://[64:ff9b::7f00:1]",
			"http://[64:ff9b::10.0.0.1]",
			"http://[64:ff9b:1::808:808]",
			"http://[2002:7f00:1::]",
			"http://[2002:c0a8:101::1]",
			"http://[2606:4700::5efe:10.0.0.1]",
			"http://[2606:4700::200:5efe:7f00:1]",
		);
	});

	test("rejects a URL without a host (#275)", () => {
		rejects("mailto:a@example.com", "urn:isbn:0451450523");
	});

	test("says why, with a code of its own, and throws from the constructor (#275)", () => {
		const issue = Public.safeParse("http://127.0.0.1").issues?.[0];
		expect(issue).toMatchObject({
			code: "private_host",
			message: "must have a public host",
			source: "url",
		});
		expect(() => new Public("http://127.0.0.1")).toThrow(InvalidPropertyValue);
		expect(codeOf("not a url")).toBe("invalid_value");

		const Hook = blueprintOf(() => ({ target: Public }));
		expect(
			Hook.safeParse({ target: "http://[::1]" }).issues?.[0],
		).toMatchObject({ code: "private_host", path: ["target"] });
	});

	test("combines with protocols and other options, and is kept by a later with (#275)", () => {
		const Web = Url.with({ hosts: "public", protocols: ["https:"], max: 40 })
			.with({ description: "Where to send" })
			.with({ hosts: "public" });
		expect(Web.safeParse("https://example.com").issues).toBeUndefined();
		expect(Web.safeParse("http://example.com").issues?.[0]?.code).toBe(
			"invalid_value",
		);
		expect(Web.safeParse("https://10.0.0.1").issues?.[0]?.code).toBe(
			"private_host",
		);
		expect(optionalOf(Web).safeParse(undefined).issues).toBeUndefined();
		expect(optionalOf(Web).safeParse("https://10.0.0.1").issues).toBeDefined();
		expect(Web.demo().value).toBe("https://example.com");
		expect(
			Url.with({ protocols: ["https:"] })
				.with({ hosts: "public" })
				.safeParse("https://127.0.0.1").issues?.[0]?.code,
		).toBe("private_host");
		expect(propertyLineageOf(Url.with({ hosts: "public" }))).toMatchObject({
			kind: "refined",
			options: { hosts: "public" },
		});
	});

	test("ctx.url(options) applies hosts, as Url.with does (#275)", () => {
		const Hook = blueprintOf((ctx) => ({
			target: ctx.url({ hosts: "public" } as never),
		}));
		expect(
			Hook.safeParse({ target: "http://127.0.0.1" }).issues?.[0]?.code,
		).toBe("private_host");
	});

	test("takes only public (#275)", () => {
		expect(() => Url.with({ hosts: "private" as never })).toThrow(
			InvalidUrlOptions,
		);
		expect(Url.safeParse("http://127.0.0.1").issues).toBeUndefined();
	});
});
