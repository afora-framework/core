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
