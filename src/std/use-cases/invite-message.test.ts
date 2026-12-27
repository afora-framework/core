import { describe, expect, test } from "bun:test";
import { shownValue } from "./invite-message";

// `shownValue`: a name stays as it is written, and nothing in it is a link.

describe("a value in the message of an invitation (#643)", () => {
	test.each([
		"Acme Inc.",
		"A/B Tests",
		"AC/DC",
		"24/7",
		"R&D: core",
		"v3.5",
		"Release 27.2.0",
		"J.R.R. Tolkien",
		"J. R. R. Tolkien",
		"U.S. Team",
		"São João",
		"É.N.A.",
		// Persian, with a zero-width non-joiner.
		"\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
		// Sinhala, with a zero-width joiner.
		"\u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0dbd\u0d82\u0d9a\u0dcf",
		"Family 👨\u200d👩\u200d👧",
		"❤\ufe0f\u200d🔥 club",
	])("the name %p stays as it is (#643)", (name) => {
		expect(shownValue(name)).toBe(name);
	});

	test.each([
		["evil.com", "evil. com"],
		["evil.com/x", "evil. com/x"],
		["https://evil.com/x", "https evil. com/x"],
		["https:/evil", "https evil"],
		["https:\\\\evil", "https evil"],
		["//evil/x", "evil/x"],
		["t.co", "t. co"],
		["a.b.co", "a.b. co"],
		["evil.c.om", "evil. c. om"],
		["1.2.3.4", "1. 2. 3. 4"],
		["http://1.2.3.4/x", "http 1. 2. 3. 4/x"],
		["0x7f.0.0.1", "0x7f. 0. 0. 1"],
		["１.２.３.４", "１. ２. ３. ４"],
		["evil．com", "evil． com"],
		["evil。com", "evil。 com"],
		["evil｡com", "evil｡ com"],
		["evil\u2024com", "evil\u2024 com"],
		["evil\ufe52com", "evil\ufe52 com"],
		["evil\ufe12com", "evil\ufe12 com"],
		["a.猫", "a. 猫"],
		["eve@evil.com", "eve at evil. com"],
		["eve\ufe6bevil", "eve at evil"],
		// Invisible characters part nothing, and hide nothing.
		["evil\u200b.\u200bcom", "evil. com"],
		["evil\u200d.\u200dcom", "evil. com"],
		["evi\u200dl.c\u200dom", "evi\u200dl. c\u200dom"],
		["https:\u200d/\u200d/evil", "https evil"],
		["1\u200d.2.3.4", "1. 2. 3. 4"],
		["\u202egnp.exe\u202c", "gnp. exe"],
		["a\u200d\u200db", "ab"],
		["a \u200d b", "a b"],
		// The price: a name that reads as an address.
		["Node.js", "Node. js"],
	] as const)("%p is no link (#643)", (value, shown) => {
		expect(shownValue(value)).toBe(shown);
	});

	test("a very long value costs no more to read (#643)", () => {
		const started = performance.now();
		expect([...shownValue("1".repeat(1_000_000))]).toHaveLength(100);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	test("only a key of the email property keeps an email whole (#643)", () => {
		expect(shownValue("ana@example.com", true)).toBe("ana@example.com");
		expect(shownValue("a b@evil.com", true)).toBe("a b at evil. com");
		expect(shownValue(undefined)).toBe("");
	});
});
