import { describe, expect, test } from "bun:test";
import { canCompare, copyOfStored, sameStored } from "./stored-row";

class Money {
	readonly #cents: number;
	constructor(cents: number) {
		this.#cents = cents;
	}
	get cents() {
		return this.#cents;
	}
}

const bytes = (...values: number[]) => new Uint8Array(values);
const same = (a: unknown, b: unknown) => sameStored(a, b, false);

describe("a stored row compared with another", () => {
	test("plain data, whatever the order of its keys", () => {
		const row = () => ({ a: [1, { b: null }], at: new Date(5), n: Number.NaN });
		expect(
			same(row(), { n: Number.NaN, at: new Date(5), a: [1, { b: null }] }),
		).toBe(true);
		expect(same(row(), { ...row(), at: new Date(6) })).toBe(false);
		expect(same(row(), { ...row(), a: [1, { c: null }] })).toBe(false);
		expect(same({ a: undefined }, { b: undefined })).toBe(false);
		expect(same([1], [1, 2])).toBe(false);
		expect(same(new Map([["a", [1]]]), new Map([["a", [1]]]))).toBe(true);
		expect(same(new Set([1]), new Set([2]))).toBe(false);
	});

	test("bytes, by what they hold", () => {
		expect(same(Buffer.from("abc"), Buffer.from("abc"))).toBe(true);
		expect(same(Buffer.from("abc"), Buffer.from("abd"))).toBe(false);
		expect(same(bytes(1, 2).buffer, bytes(1, 2).buffer)).toBe(true);
		expect(same(bytes(1, 2).buffer, bytes(1, 3).buffer)).toBe(false);
		expect(
			same(new DataView(bytes(1).buffer), new DataView(bytes(2).buffer)),
		).toBe(false);
		// The part of a buffer a view shows, not the rest of it.
		expect(same(bytes(9, 1).subarray(1), bytes(1))).toBe(true);
	});

	test("a large value takes no time to speak of", () => {
		const one = Buffer.alloc(4 * 1024 * 1024, 1);
		const other = Buffer.from(one);
		const started = performance.now();
		expect(same({ one }, { one: other })).toBe(true);
		expect(performance.now() - started).toBeLessThan(500);
	});

	test("an object of a class of its own is never called the same by itself", () => {
		const pairs = [
			[new Money(1), new Money(1)],
			[new Money(1), new Money(2)],
			[new URL("http://a.test"), new URL("http://b.test")],
		] as const;
		for (const [a, b] of pairs) {
			expect(canCompare({ list: [a] })).toBe(false);
			expect(sameStored({ list: [a] }, { list: [b] }, false)).toBe(false);
			expect(sameStored({ list: [a] }, { list: [b] }, true)).toBe(true);
			// What can be told around it still counts.
			expect(sameStored({ a, n: 1 }, { a: b, n: 2 }, true)).toBe(false);
			expect(sameStored(a, {}, true)).toBe(false);
		}
		expect(canCompare({ a: [new Date(), bytes(1), null, 1n] })).toBe(true);
	});

	test("a copy shares only what cannot be compared", () => {
		const money = new Money(5);
		const row = {
			list: [{ a: 1 }],
			at: new Date(5),
			raw: Buffer.from("abc"),
			map: new Map([["k", { v: 1 }]]),
			money,
			...JSON.parse('{"__proto__": {"b": 1}}'),
		};
		const copy = copyOfStored(row);
		expect(sameStored(copy, row, false)).toBe(true);
		expect(copy.money).toBe(money);
		expect(copy.raw).toBeInstanceOf(Buffer);
		(copy.list[0] as { a: number }).a = 2;
		copy.at.setTime(0);
		copy.raw[0] = 0;
		(copy.map.get("k") as { v: number }).v = 2;
		expect(row.list[0]?.a).toBe(1);
		expect(row.at.getTime()).toBe(5);
		expect(row.raw.toString()).toBe("abc");
		expect(row.map.get("k")?.v).toBe(1);
	});
});
