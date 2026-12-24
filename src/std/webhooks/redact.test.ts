import { describe, expect, test } from "bun:test";
import { withoutSecrets } from "./redact";

const urlOf = (values: readonly string[], path = "/") =>
	new URL(
		`https://a.example.com${path}?${values.map((value) => `k=${value}`).join("&")}`,
	);
const timed = (work: () => string) => {
	const started = performance.now();
	const text = work();
	return { text, ms: performance.now() - started };
};

describe("withoutSecrets", () => {
	test("what replaces a value is never searched again, whatever the values (#335)", () => {
		const values =
			"e,r,m,o,v,d,ov,rem,ed,mo,re,ve,em,oved,mov,emo,ved,remo,ove,emov,remov,move,moved,emove,emoved,remove,removed".split(
				",",
			);
		const answer = "removed".repeat(1170);
		const { text, ms } = timed(() =>
			withoutSecrets(answer, urlOf(values), [], false),
		);
		expect(text.length).toBeLessThanOrEqual(answer.length * 5);
		expect(ms).toBeLessThan(500);
		expect(
			withoutSecrets("a moved b", urlOf(["moved", "remo", "oved"]), [], false),
		).toBe("a [removed] b");
	});

	test("the longest URL takes a bounded time and gives a bounded text (#335)", () => {
		const many = (each: (at: number) => string) => {
			const values: string[] = [];
			for (let at = 0; urlOf(values).href.length < 2030; at++) {
				values.push(each(at));
			}
			return urlOf(values);
		};
		const cases: [URL, string][] = [
			[many((at) => at.toString(36).padStart(4, "a")), "aaa1"],
			[many((at) => "a".repeat(4 + (at % 60))), "a"],
			[many((at) => `%2F%2f+${at}`), "%2F%2f+1"],
			[urlOf(["x"], `/${"a".repeat(2000)}`), "/aaaaaaaa"],
			[urlOf(["x"], `/${"%2F".repeat(660)}`), "%2f"],
			[urlOf(["x"], "/a"), "/a"],
		];
		for (const [url, seed] of cases) {
			const answer = seed.repeat(8192).slice(0, 8192);
			for (const cut of [false, true]) {
				const { text, ms } = timed(() =>
					withoutSecrets(answer, url, ["s"], cut),
				);
				expect(text.length).toBeLessThanOrEqual(answer.length * 5);
				expect(ms).toBeLessThan(1000);
			}
		}
	});

	test("values that overlap leave no part of each other (#335)", () => {
		const url = urlOf(["abcdef", "defSECRET", "SECRETxyz"]);
		expect(withoutSecrets("<abcdefSECRETxyz>", url, [], false)).toBe(
			"<[removed]>",
		);
	});

	test("a value shorter than 4 characters is removed only with the whole query (#335)", () => {
		const url = new URL("https://a.example.com/in?v=1&key=t0ken");
		expect(withoutSecrets("error 401 at line 12", url, [], false)).toBe(
			"error 401 at line 12",
		);
		expect(withoutSecrets("POST /in?v=1&key=t0ken", url, [], false)).toBe(
			"POST [removed]",
		);
		expect(withoutSecrets("key t0ken", url, [], false)).toBe("key [removed]");
	});
});
