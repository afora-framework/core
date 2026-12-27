import { describe, expect, test } from "bun:test";
import { CsvRefused, decodeCell, encodeCell, encodeRow, readCsv } from "./csv";

const limits = { maxColumns: 5, maxCellLength: 20, maxRows: 10 };
const rowsOf = (text: string, delimiter = ",") => [
	...readCsv(text, delimiter, limits),
];
const values = (text: string, delimiter = ",") =>
	rowsOf(text, delimiter).map(({ cells }) => cells.map((cell) => cell.value));

describe("CSV", () => {
	test("a cell a spreadsheet would run is written as text, headers included (#665)", () => {
		for (const start of ["=", "+", "-", "@", "\t", "\r", "\n", "＝"]) {
			const written = encodeCell(`${start}1`, ",");
			expect(written.replace(/^"/, "").startsWith("'")).toBe(true);
		}
		expect(encodeRow(["=a"], ",")).toBe("'=a\r\n");
		// A number stays a number.
		expect(encodeCell(-5, ",")).toBe("-5");
	});

	test("delimiters, quotes and line breaks are quoted by RFC 4180 (#665)", () => {
		expect(encodeCell('a "b"', ",")).toBe('"a ""b"""');
		for (const value of ["a,b", "a;b", "a\tb", "a\nb"]) {
			expect(encodeCell(value, ",")).toBe(`"${value}"`);
		}
		expect(encodeCell("", ",")).toBe('""');
		expect(encodeCell(undefined, ",")).toBe("");
	});

	test("what is written is read back, apostrophes included (#665)", () => {
		for (const value of [
			"=1+1",
			"'=1+1",
			"''+x",
			"'plain",
			"-5",
			"\t x ",
			'a,"b"\r\nc',
			"",
		]) {
			const [row] = rowsOf(encodeRow([value], ","));
			expect(decodeCell(row?.cells[0]?.value ?? "missing")).toBe(value);
		}
	});

	test("reads a byte order mark, CRLF, quoted line breaks and an empty last line (#665)", () => {
		expect(values('﻿a,b\r\n"x\r\ny",2\r\n')).toEqual([
			["a", "b"],
			["x\r\ny", "2"],
		]);
		expect(rowsOf("a\n1").map(({ row }) => row)).toEqual([1, 2]);
		// A blank line is no row, and is still counted.
		expect(rowsOf("a\n\n1\n").map(({ row }) => row)).toEqual([1, 3]);
		expect(values("a;b\r1;2", ";")).toEqual([
			["a", "b"],
			["1", "2"],
		]);
	});

	test("tells a quoted empty cell from an absent one (#665)", () => {
		const [row] = rowsOf('"",');
		expect(row?.cells.map(({ quoted }) => quoted)).toEqual([true, false]);
	});

	test("refuses a broken file and each limit while reading (#665)", () => {
		const refused = (text: string) => {
			try {
				rowsOf(text);
			} catch (error) {
				if (error instanceof CsvRefused) return [error.row, error.message];
				throw error;
			}
			return undefined;
		};
		expect(refused('a\n"open')?.[0]).toBe(2);
		expect(refused('"a"b')?.[0]).toBe(1);
		expect(refused(`a\n${"x".repeat(21)}`)?.[1]).toContain("20 characters");
		expect(refused("a,b,c,d,e,f")?.[1]).toContain("5 columns");
		expect(refused(`a\n${"1\n".repeat(11)}`)?.[1]).toContain("10 rows");
		// Refused at the row past the limit: the rest is never read.
		const read = readCsv(`a\n${"1\n".repeat(11)}"`, ",", limits);
		expect(() => [...read]).toThrow("10 rows");
		// A row with too many cells is told as such, and they are not kept.
		const [, row] = rowsOf(`a\n${"1,".repeat(100)}1`);
		expect(row?.cells.length).toBe(2);
	});
});

/** Reads as a spreadsheet does: a quote opens at the start of a field, and what follows its end is kept. */
function lenient(text: string, delimiter: string): string[] {
	const cells: string[] = [];
	let cell = "";
	let quoted = false;
	let start = true;
	for (let at = 0; at < text.length; at++) {
		const char = text[at] as string;
		if (quoted) {
			if (char !== '"') cell += char;
			else if (text[at + 1] === '"') {
				cell += char;
				at++;
			} else quoted = false;
		} else if (char === '"' && start) {
			quoted = true;
			start = false;
		} else if (char === delimiter || char === "\n" || char === "\r") {
			cells.push(cell);
			cell = "";
			start = true;
		} else {
			cell += char;
			start = false;
		}
	}
	return [...cells, cell];
}

describe("CSV, over the four delimiters (#665)", () => {
	const delimiters = [",", ";", "\t", "|"];
	const alphabet = [..."ab \"'=+-@,;|\t\r\n＝"];
	// A fixed sequence, so that a failure repeats.
	let seed = 7;
	const next = (most: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % most;
	};
	const word = () =>
		Array.from(
			{ length: next(10) },
			() => alphabet[next(alphabet.length)],
		).join("");

	test("no cell starts a formula by any delimiter, and each is read back (#665)", () => {
		for (let run = 0; run < 20_000; run++) {
			const delimiter = delimiters[run % 4] as string;
			const row = [word(), word(), word()];
			const written = encodeRow(row, delimiter);
			const [read] = readCsv(written, delimiter, {
				maxColumns: 3,
				maxCellLength: 100,
				maxRows: 1,
			});
			// A row of three empty cells is told apart from a blank line by its quotes.
			expect(read?.cells.map(({ value }) => decodeCell(value))).toEqual(row);
			for (const other of delimiters) {
				const bad = lenient(written, other).find((cell) =>
					/^[=+\-@＝]/.test(cell),
				);
				if (bad !== undefined) {
					expect({ row, delimiter, other, bad }).toBeUndefined();
				}
			}
		}
	});
});
