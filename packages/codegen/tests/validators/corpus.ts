import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");

/** Every `*.test.ts` under `dir`, at any depth. */
function testFiles(dir: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...testFiles(path));
		else if (entry.name.endsWith(".test.ts")) found.push(path);
	}
	return found;
}

/**
 * The strings and numbers written in the tests of the Std properties of
 * `@afora/core` (`src/std/**\/*.test.ts`): the emails, URLs, slugs, dates,
 * phones, passwords and amounts they accept and reject. Double-quoted
 * strings are read as JSON; anything else is left out.
 */
function literalsOfStdTests(): unknown[] {
	const values = new Set<unknown>();
	for (const file of testFiles(join(ROOT, "src/std"))) {
		const text = readFileSync(file, "utf8");
		for (const [literal] of text.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
			try {
				const value = JSON.parse(literal);
				if (typeof value === "string" && value.length <= 300) values.add(value);
			} catch {
				// Not JSON (an escape JSON lacks): left out.
			}
		}
		for (const [number] of text.matchAll(
			/(?<![\w.$])-?\d+(?:\.\d+)?(?![\w.])/g,
		)) {
			const value = Number(number);
			if (Number.isFinite(value)) values.add(value);
		}
	}
	return [...values];
}

/** Values chosen for the edges of the Std properties and of the runtime. */
const EDGES: unknown[] = [
	undefined,
	null,
	true,
	false,
	0,
	-0,
	1,
	-1,
	1.5,
	0.1 + 0.2,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	-Number.MAX_SAFE_INTEGER,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	10n,
	"",
	" ",
	"a",
	"  Alice  ",
	"Olá, Mundo & Cia",
	"  Java\tScript:alert(1)",
	"javascript:alert(1)",
	"https://example.com",
	" https://Example.com/a?b=c ",
	"mailto:a@example.com",
	"data:text/html,x",
	"ftp://example.com",
	" ANA@Example.COM ",
	"ana@example.com",
	"not an email",
	"a@b",
	"+5511999999999",
	"(11) 99999-9999",
	"+55 (11) 9.9999-9999",
	"127.0.0.1",
	" 10.0.0.1 ",
	"::1",
	"2001:db8::8a2e:370:7334",
	"256.1.1.1",
	"2026-01-01",
	"2024-02-29",
	"2026-02-29",
	"2026-13-01",
	"2026-01-01T00:00:00.000Z",
	"2026-01-01T00:00:00Z",
	"2026-01-01t00:00:00z",
	"2026-01-01T00:00:00+03:00",
	"1990-12-31T23:59:60Z",
	"1990-12-31T22:59:60-01:00",
	"2026-01-01T00:00:00Z[Europe/Paris]",
	"2026-01-01T25:00:00Z",
	"2026-01-01T00:00:00",
	"01A173D2-051C-77BB-8166-A371E999573E",
	"01a173d2-051c-77bb-8166-a371e999573e",
	"6f1c2b9e-3d4a-4e8b-9f2a-1c3b5d7e9f0a",
	"demo-slug",
	"Demo Slug",
	"---",
	"ação",
	"😀",
	"😀😀",
	"a😀",
	"é",
	"\u0000",
	"x".repeat(255),
	"x".repeat(256),
	"draft",
	"published",
	"USD",
	"BRL",
	"usd",
	"$argon2id$v=19$m=65536,t=2,p=1$YO5NNmxyK9+adO95GxWsAaUX4TULmT3IGhTYfpshXl0$/C89OCh7bhDY2cR2UkgvOV3dPlkghNLhv/DJsdopwMo",
	"Demo@123",
	[],
	[1, 2],
	["a", "b"],
	// A list with a hole: an item core reads as undefined.
	Object.assign(new Array(2), { 1: "hole" }),
	{},
	{ amount: 1999, currency: "USD" },
	{ amount: -0, currency: "BRL" },
	{ amount: 1.5, currency: "USD" },
	{ amount: 10, currency: "usd" },
	{ amount: 10, currency: "USD", extra: true },
	{ a: 1 },
	{ nested: { deep: [1, { x: null }] } },
	JSON.parse('{"__proto__": {"x": 1}}'),
	Object.create(null),
	new Date(0),
	() => 1,
	Symbol("s"),
	new Map(),
	new File(["png"], "a.png", { type: "image/png" }),
	new File(["svg"], "a.svg", { type: "image/svg+xml" }),
	new File(["x".repeat(2000)], "big.bin", {
		type: "application/octet-stream",
	}),
	new Blob(["b"], { type: "text/plain; charset=utf-8" }),
	new Blob([]),
];

/** A cycle, which JSON cannot hold. */
const cycle: Record<string, unknown> = { a: 1 };
cycle.self = cycle;

/** Nested past the depth `json` reads. */
let deep: unknown = 1;
for (let level = 0; level < 1001; level++) deep = [deep];

/** The leaf values every property of the differential test is given. */
export const LEAVES: readonly unknown[] = [
	...EDGES,
	cycle,
	deep,
	...literalsOfStdTests(),
];

/** A generator of numbers in [0, 1) with a fixed seed (mulberry32). */
export function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
