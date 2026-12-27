/** CSV of RFC 4180, as an export writes it and an import reads it. */

/**
 * Where a spreadsheet may start a cell: the start of the text, and after any
 * delimiter or line break inside it, as one of another locale splits by
 * another delimiter than the file's. Quotes there do not keep it apart.
 */
const AT_START = "(?<=^|[,;\\t|\\r\\n])";
/** A start a spreadsheet would run, behind the quotes that may be before it. */
const RUNS = "[\"']*[=+\\-@\\t\\r\\n＝＋－＠]";
const TOLD = new RegExp(`${AT_START}(?=${RUNS})`, "g");
const GUARDED = new RegExp(`${AT_START}'(?=${RUNS})`, "g");
const QUOTED = /[",;\t\r\n]|^ | $/;

/**
 * The text of a string cell: each start a spreadsheet would run gets an
 * apostrophe, which `decodeCell` takes away again.
 */
const guardCell = (value: string): string => value.replace(TOLD, "'");

/** The string a guarded cell stands for. */
export const decodeCell = (value: string): string =>
	value.replace(GUARDED, "");

/**
 * One cell of a row. No value is an empty cell, and an empty string `""`. A
 * number or a boolean is written as it is, so that -5 stays a number.
 */
export function encodeCell(value: unknown, delimiter: string): string {
	if (value === undefined || value === null) return "";
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	const text = typeof value === "string" ? value : JSON.stringify(value);
	if (text === "") return '""';
	const guarded = guardCell(text);
	return QUOTED.test(guarded) || guarded.includes(delimiter)
		? `"${guarded.replaceAll('"', '""')}"`
		: guarded;
}

/** A line of the file. */
export const encodeRow = (
	values: readonly unknown[],
	delimiter: string,
): string =>
	`${values.map((value) => encodeCell(value, delimiter)).join(delimiter)}\r\n`;

/** Why a file cannot be read, at the row a person counts, the first being 1. */
export class CsvRefused extends Error {
	constructor(
		readonly row: number,
		reason: string,
	) {
		super(reason);
		this.name = "CsvRefused";
	}
}

export interface CsvLimits {
	readonly maxColumns: number;
	readonly maxCellLength: number;
	/** The rows below the first, which is the header. */
	readonly maxRows: number;
}

interface CsvCell {
	readonly value: string;
	readonly quoted: boolean;
}

export interface CsvRow {
	readonly row: number;
	readonly cells: readonly CsvCell[];
}

/**
 * The rows of `text`, one at a time, each limit refused as soon as it is
 * passed. A byte order mark is dropped, CRLF, LF and CR end a row, and a
 * blank line is no row but is counted. The first row has `maxColumns` cells
 * at most; a row below it keeps one cell more than the first at most, enough
 * to tell that it has too many.
 */
export function* readCsv(
	text: string,
	delimiter: string,
	{ maxColumns, maxCellLength, maxRows }: CsvLimits,
): Generator<CsvRow> {
	let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	let row = 0;
	let below = 0;
	let width: number | undefined;
	const length = text.length;
	const ends = (char: string): boolean =>
		char === delimiter || char === "\n" || char === "\r";
	while (at < length) {
		row++;
		const cells: CsvCell[] = [];
		let blank = true;
		for (;;) {
			const quoted = text[at] === '"';
			let value = "";
			const add = (part: string): void => {
				if (value.length + part.length > maxCellLength) {
					throw new CsvRefused(
						row,
						`a cell has more than ${maxCellLength} characters`,
					);
				}
				value += part;
			};
			if (quoted) {
				at++;
				for (;;) {
					const close = text.indexOf('"', at);
					if (close < 0) {
						throw new CsvRefused(row, "a quoted cell never ends");
					}
					add(text.slice(at, close));
					at = close + 1;
					if (text[at] !== '"') break;
					add('"');
					at++;
				}
				if (at < length && !ends(text[at] as string)) {
					throw new CsvRefused(row, "a quoted cell is followed by more text");
				}
			} else {
				let end = at;
				while (end < length && !ends(text[end] as string)) end++;
				add(text.slice(at, end));
				at = end;
			}
			if (quoted || value !== "") blank = false;
			if (width === undefined) {
				if (cells.length === maxColumns) {
					throw new CsvRefused(row, `more than ${maxColumns} columns`);
				}
				cells.push({ value, quoted });
			} else if (cells.length <= width) cells.push({ value, quoted });
			if (text[at] !== delimiter) break;
			blank = false;
			at++;
		}
		if (text[at] === "\r") at++;
		if (text[at] === "\n") at++;
		if (blank) continue;
		if (width === undefined) width = cells.length;
		else if (++below > maxRows) {
			throw new CsvRefused(row, `more than ${maxRows} rows`);
		}
		yield { row, cells };
	}
}
