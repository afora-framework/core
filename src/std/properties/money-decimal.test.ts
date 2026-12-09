import { describe, expect, test } from "bun:test";
import { Exception } from "../../core/exception/exception";
import * as exceptions from "./exceptions";
import * as money from "./money";

type FromDecimal = (value: unknown, currency: string) => number;
type ToDecimal = (amount: number, currency: string) => string;

/** Read off the module so that the file runs before the helpers exist. */
const fromDecimal = (money as Record<string, unknown>)
	.moneyFromDecimal as FromDecimal;
const toDecimal = (money as Record<string, unknown>)
	.moneyToDecimal as ToDecimal;
const InvalidMoneyAmount = (exceptions as Record<string, unknown>)
	.InvalidMoneyAmount as new (
	...args: never[]
) => Exception;

/** What `moneyFromDecimal` throws, or undefined when it returns. */
function thrown(value: unknown, currency: string): unknown {
	try {
		fromDecimal(value, currency);
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("moneyFromDecimal (#196)", () => {
	test("is a function, and so is moneyToDecimal (#196)", () => {
		expect(typeof fromDecimal).toBe("function");
		expect(typeof toDecimal).toBe("function");
		expect(typeof InvalidMoneyAmount).toBe("function");
	});

	test("reads a decimal string of major units as integer minor units (#196)", () => {
		expect(fromDecimal("12.34", "BRL")).toBe(1234);
		expect(fromDecimal("12.3", "BRL")).toBe(1230);
		expect(fromDecimal("12", "BRL")).toBe(1200);
		expect(fromDecimal("0.05", "BRL")).toBe(5);
		expect(fromDecimal("0", "BRL")).toBe(0);
		expect(fromDecimal("-12.34", "BRL")).toBe(-1234);
	});

	test("follows the decimals of the currency: 0, 3 and 4 (#196)", () => {
		expect(fromDecimal("1000", "JPY")).toBe(1000);
		expect(fromDecimal("-5", "JPY")).toBe(-5);
		expect(fromDecimal("1.234", "BHD")).toBe(1234);
		expect(fromDecimal("-0.005", "BHD")).toBe(-5);
		expect(fromDecimal("0.5", "BHD")).toBe(500);
		expect(fromDecimal("1.2345", "CLF")).toBe(12345);
	});

	test("holds -0 as 0 (#196)", () => {
		expect(Object.is(fromDecimal("-0", "BRL"), 0)).toBe(true);
		expect(Object.is(fromDecimal("-0.00", "BRL"), 0)).toBe(true);
	});

	test("rejects more decimals than the currency has, with no rounding (#196)", () => {
		for (const [value, currency] of [
			["12.345", "BRL"],
			["12.001", "BRL"],
			["1.5", "JPY"],
			["1.", "BRL"],
			["1.2345", "BHD"],
		] as const) {
			expect(thrown(value, currency)).toBeInstanceOf(InvalidMoneyAmount);
		}
	});

	test("rejects an exponent, an empty string, a lone sign and whitespace (#196)", () => {
		for (const value of [
			"1e3",
			"1E3",
			"",
			"-",
			"+",
			" ",
			" 1",
			"1 ",
			"1 0",
			"\n1",
			"1,00",
			"1,000.00",
			"1_000",
			"+1",
			".5",
			"--1",
			"0x10",
			"NaN",
			"Infinity",
			"1.2.3",
		]) {
			expect(thrown(value, "BRL")).toBeInstanceOf(InvalidMoneyAmount);
		}
	});

	test("rejects what is not a string (#196)", () => {
		for (const value of [12.34, 1234, null, undefined, {}, ["1"], 1n]) {
			expect(thrown(value, "BRL")).toBeInstanceOf(InvalidMoneyAmount);
		}
	});

	test("rejects an amount that is not a safe integer of minor units (#196)", () => {
		expect(fromDecimal("90071992547409.91", "BRL")).toBe(
			Number.MAX_SAFE_INTEGER,
		);
		expect(thrown("90071992547409.92", "BRL")).toBeInstanceOf(
			InvalidMoneyAmount,
		);
		expect(thrown("9007199254740993", "JPY")).toBeInstanceOf(
			InvalidMoneyAmount,
		);
		expect(thrown(`1${"0".repeat(40)}`, "BRL")).toBeInstanceOf(
			InvalidMoneyAmount,
		);
	});

	test("the exception is of the Property layer, with the value and the currency in details (#196)", () => {
		const error = thrown("12.345", "BRL") as Exception & {
			details: { value: unknown; currency: string };
		};
		expect(error).toBeInstanceOf(Exception);
		expect(error.name).toBe("InvalidMoneyAmount");
		expect(error.layer).toBe("property" as never);
		expect(error.details.value).toBe("12.345");
		expect(error.details.currency).toBe("BRL");
		expect(error.message).toContain("2");
	});
});

describe("moneyToDecimal (#196)", () => {
	test("writes minor units as a decimal string of major units (#196)", () => {
		expect(toDecimal(1234, "BRL")).toBe("12.34");
		expect(toDecimal(1230, "BRL")).toBe("12.30");
		expect(toDecimal(5, "BRL")).toBe("0.05");
		expect(toDecimal(0, "BRL")).toBe("0.00");
		expect(toDecimal(-1234, "BRL")).toBe("-12.34");
		expect(toDecimal(-5, "BRL")).toBe("-0.05");
	});

	test("follows the decimals of the currency: 0, 3 and 4 (#196)", () => {
		expect(toDecimal(1000, "JPY")).toBe("1000");
		expect(toDecimal(-5, "JPY")).toBe("-5");
		expect(toDecimal(1234, "BHD")).toBe("1.234");
		expect(toDecimal(-5, "BHD")).toBe("-0.005");
		expect(toDecimal(500, "BHD")).toBe("0.500");
		expect(toDecimal(12345, "CLF")).toBe("1.2345");
	});

	test("writes -0 as zero, with no sign (#196)", () => {
		expect(toDecimal(-0, "BRL")).toBe("0.00");
	});

	test("handles the largest safe integer exactly (#196)", () => {
		expect(toDecimal(Number.MAX_SAFE_INTEGER, "BRL")).toBe("90071992547409.91");
		expect(toDecimal(-Number.MAX_SAFE_INTEGER, "JPY")).toBe(
			`-${Number.MAX_SAFE_INTEGER}`,
		);
	});

	test("rejects what is not a safe integer (#196)", () => {
		for (const amount of [
			12.5,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			2 ** 53,
			"1234",
		]) {
			let error: unknown;
			try {
				toDecimal(amount as number, "BRL");
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeInstanceOf(InvalidMoneyAmount);
		}
	});
});

describe("the two helpers round trip (#196)", () => {
	/** A small deterministic generator, so the cases are the same on every run. */
	function generator(seed: number) {
		let state = seed;
		return () => {
			state = (state * 1664525 + 1013904223) % 2 ** 32;
			return state / 2 ** 32;
		};
	}

	test("minor units to a string and back, over many values and currencies (#196)", () => {
		const next = generator(196);
		for (const currency of ["JPY", "BRL", "USD", "BHD", "CLF"]) {
			for (let index = 0; index < 400; index++) {
				const digits = 1 + Math.floor(next() * 15);
				const amount =
					Math.floor(next() * 10 ** digits) * (next() < 0.5 ? -1 : 1);
				expect(fromDecimal(toDecimal(amount, currency), currency)).toBe(
					amount === 0 ? 0 : amount,
				);
			}
		}
		for (const amount of [0, 1, -1, 99, 100, 101, 999, 1000, 12345678]) {
			for (const currency of ["JPY", "BRL", "BHD"]) {
				expect(fromDecimal(toDecimal(amount, currency), currency)).toBe(amount);
			}
		}
	});

	test("a canonical string to an amount and back is the same string (#196)", () => {
		const next = generator(7);
		for (const [currency, decimals] of [
			["JPY", 0],
			["BRL", 2],
			["BHD", 3],
		] as const) {
			for (let index = 0; index < 300; index++) {
				const whole = String(Math.floor(next() * 10 ** (1 + (index % 9))));
				const fraction = Array.from({ length: decimals }, () =>
					Math.floor(next() * 10),
				).join("");
				const text = decimals === 0 ? whole : `${whole}.${fraction}`;
				expect(toDecimal(fromDecimal(text, currency), currency)).toBe(text);
			}
		}
	});

	test("a string with fewer decimals comes back padded to the canonical form (#196)", () => {
		expect(toDecimal(fromDecimal("12.3", "BRL"), "BRL")).toBe("12.30");
		expect(toDecimal(fromDecimal("12", "BRL"), "BRL")).toBe("12.00");
		expect(toDecimal(fromDecimal("-0", "BRL"), "BRL")).toBe("0.00");
	});
});
