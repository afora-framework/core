/**
 * `toSlug` against slugify 1.6.9, the library `Slug` used before (#235),
 * with the options `Slug` gave it: the same slug for every value.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import slugify from "slugify";
import { toSlug } from "./to-slug";

const reference = (value: string) =>
	slugify(value, { lower: true, strict: true, trim: true });

describe("toSlug makes the slug slugify made", () => {
	test("the examples (#235)", () => {
		const cases: [string, string][] = [
			["Hello World!", "hello-world"],
			["Olá, Mundo & Cia", "ola-mundo-and-cia"],
			["Straße", "strasse"],
			["Preço: 10€", "preco-10euro"],
			["50% off | 5$", "50percent-off-or-5dollar"],
			["a < b > c", "a-less-b-greater-c"],
			["Ærøskøbing Œuvre", "aeroskobing-oeuvre"],
			["Москва", "moskva"],
			["Ελληνικά", "ellhnika"],
			["東京 tokyo", "tokyo"],
			["😀 smile", "smile"],
			["  --a — b – c--  ", "a-b-c"],
			["snake_case.and.dots", "snakecaseanddots"],
			["tab\tnew\nline nbsp", "tab-new-line-nbsp"],
			["MiXeD CaSe", "mixed-case"],
			["é combining", "e-combining"],
			["", ""],
			["!!!", ""],
		];
		for (const [value, slug] of cases) {
			expect(reference(value)).toBe(slug);
			expect(toSlug(value)).toBe(slug);
		}
	});

	test("every character of the BMP, alone and between letters (#235)", () => {
		const differ: string[] = [];
		for (let code = 0; code <= 0xffff; code++) {
			const char = String.fromCharCode(code);
			for (const value of [char, `a${char}b`, `${char} ${char}`]) {
				if (toSlug(value) !== reference(value)) differ.push(value);
			}
		}
		expect(differ).toEqual([]);
	});

	test("random text of letters, symbols, spaces and other scripts (#235)", () => {
		const alphabet = [
			..."abcXYZ019 \t\n-–—_.,;:!?&$%<>|'\"()[]{}@#*+~/\\",
			..."àÁçÇßẞøØæÆœŒðÞñÑüÜ€£¥¢©®™°±×÷",
			..."АбВгДёЖзИйЩъЫьЭюЯΑβΓδΘλΣςΩάΐ",
			..."ابتثجحخدذرزسشصضطظعغفقكلمنهوي٠٩۰۹ﻻﻵ",
			..."ԱբԳդ აბგდ 東京大阪한국어 ไทย฿",
			"😀",
			"́",
			" ",
			"　",
			"﻿",
		];
		let seed = 235;
		const next = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed;
		};
		const differ: string[] = [];
		for (let run = 0; run < 20_000; run++) {
			let value = "";
			const length = next() % 24;
			for (let at = 0; at < length; at++) {
				value += alphabet[next() % alphabet.length];
			}
			if (toSlug(value) !== reference(value)) differ.push(value);
		}
		expect(differ).toEqual([]);
	});
});

test("the licence of slugify ships with the port: its notice in the code and its MIT text in THIRD_PARTY_NOTICES (#235)", () => {
	const root = join(import.meta.dir, "../../..");
	const code = readFileSync(join(import.meta.dir, "to-slug.ts"), "utf8");
	const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES"), "utf8");
	const license = readFileSync(
		join(root, "node_modules/slugify/LICENSE"),
		"utf8",
	);
	expect(code.startsWith("/*! ")).toBe(true);
	expect(code).toContain("slugify 1.6.9, Copyright (c) Simeon Velichkov");
	expect(code).toContain("THIRD_PARTY_NOTICES");
	expect(notices).toContain(license.trim());
	const files = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
		.files as string[];
	expect(files).toContain("THIRD_PARTY_NOTICES");
});
