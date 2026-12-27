/** The rows of the file an import reads, each limit refused as it is passed. */

import type { AnyBlueprint } from "../../core/blueprint/types/blueprint.interface";
import { toOpenAPI } from "../../core/openapi/openapi";
import { coerceTextValues } from "../../core/output/coerce";
import { MAX_VALUE_DEPTH, TOO_DEEP_MESSAGE } from "../../core/parse/depth";
import { isPlain } from "../../core/use-case/steps/references";
import { CsvRefused, decodeCell, readCsv } from "./csv";
import type { TransferFormat } from "./transfer";
import type { TransferIssue } from "./transfer-state";

export interface FileLimits {
	readonly maxRows: number;
	readonly maxCellLength: number;
}

export interface FileRow {
	/** As a person counts it: the header of a CSV is 1. */
	readonly row: number;
	/** The input of the row, unless `issue` says why there is none. */
	readonly values: Readonly<Record<string, unknown>>;
	readonly issue?: TransferIssue;
}

/** The names of the columns a row gives as JSON: those that hold an object or a list. */
export function jsonColumnsOf(
	blueprint: AnyBlueprint,
	columns: readonly string[],
): ReadonlySet<string> {
	const { properties = {} } = toOpenAPI(blueprint) as {
		readonly properties?: Readonly<
			Record<string, { readonly type?: string | readonly string[] }>
		>;
	};
	return new Set(
		columns.filter((column) =>
			[properties[column]?.type ?? []]
				.flat()
				.some((type) => type === "object" || type === "array"),
		),
	);
}

/**
 * Whether `value`, as parsed, is nested past `MAX_VALUE_DEPTH`: told without
 * recursion, before anything walks it.
 */
function isTooDeep(value: unknown): boolean {
	const held: [unknown, number][] = [[value, 0]];
	for (let next = held.pop(); next !== undefined; next = held.pop()) {
		const [item, depth] = next;
		if (typeof item !== "object" || item === null) continue;
		if (depth > MAX_VALUE_DEPTH) return true;
		for (const child of Object.values(item)) held.push([child, depth + 1]);
	}
	return false;
}

/** Refuses the file for a value that is nested too deeply, at its row. */
function refuseDeep(row: number, value: unknown): void {
	if (isTooDeep(value)) {
		throw new CsvRefused(row, `a value ${TOO_DEEP_MESSAGE}`);
	}
}

const bad = (row: number, message: string): FileRow => ({
	row,
	values: {},
	issue: { row, code: "invalid_row", message },
});

/**
 * What makes the header of a CSV unusable. With `hidden`, a name of the file
 * is told by its position: it may be a value that no message repeats.
 */
function headerRefusal(
	names: readonly string[],
	columns: ReadonlySet<string>,
	hidden: boolean,
): string | undefined {
	const seen = new Set<string>();
	for (const [at, name] of names.entries()) {
		if (name === "") return `column ${at + 1} has no name`;
		if (seen.has(name)) return `the column "${name}" is there twice`;
		// The name comes from the file: told only up to a length.
		if (!columns.has(name)) {
			if (hidden) return `column ${at + 1} is not one of this import`;
			return `the column "${name.slice(0, 50)}" is not one of this import`;
		}
		seen.add(name);
	}
	return undefined;
}

function* csvRows(
	text: string,
	delimiter: string,
	columns: ReadonlySet<string>,
	json: ReadonlySet<string>,
	blueprint: AnyBlueprint,
	{ maxRows, maxCellLength }: FileLimits,
	hidden: boolean,
): Generator<FileRow> {
	let header: string[] | undefined;
	for (const { row, cells } of readCsv(text, delimiter, {
		maxColumns: columns.size,
		maxCellLength,
		maxRows,
	})) {
		if (header === undefined) {
			header = cells.map((cell) => decodeCell(cell.value));
			const refusal = headerRefusal(header, columns, hidden);
			if (refusal !== undefined) throw new CsvRefused(row, refusal);
			continue;
		}
		if (cells.length !== header.length) {
			yield bad(
				row,
				`the row has ${cells.length > header.length ? "more" : "fewer"} cells than the header`,
			);
			continue;
		}
		const texts: [string, string][] = [];
		for (const [at, { value, quoted }] of cells.entries()) {
			// An empty cell is no value, and "" is an empty text.
			if (value === "" && !quoted) continue;
			texts.push([header[at] as string, decodeCell(value)]);
		}
		const values = coerceTextValues(blueprint, Object.fromEntries(texts));
		for (const name of json) {
			const given = values[name];
			if (typeof given !== "string") continue;
			try {
				values[name] = JSON.parse(given);
			} catch {
				// Left as text, which the blueprint refuses.
			}
			refuseDeep(row, values[name]);
		}
		yield { row, values };
	}
}

function* jsonRows(
	text: string,
	columns: ReadonlySet<string>,
	{ maxRows, maxCellLength }: FileLimits,
	hidden: boolean,
): Generator<FileRow> {
	let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	let row = 0;
	let read = 0;
	// The longest line: every column at its longest, with room for its name.
	const maxLine = columns.size * (maxCellLength + 300);
	while (at < text.length) {
		row++;
		const end = text.indexOf("\n", at);
		const stop = end < 0 ? text.length : end;
		if (stop - at > maxLine) {
			throw new CsvRefused(row, `a line has more than ${maxLine} characters`);
		}
		const line = text.slice(at, stop).trim();
		at = stop + 1;
		if (line === "") continue;
		if (++read > maxRows) {
			throw new CsvRefused(row, `more than ${maxRows} rows`);
		}
		let given: unknown;
		try {
			given = JSON.parse(line);
		} catch {
			yield bad(row, "the line is not JSON");
			continue;
		}
		if (!isPlain(given)) {
			yield bad(row, "the line is not a JSON object");
			continue;
		}
		refuseDeep(row, given);
		const entries = Object.entries(given);
		const unknown = entries.findIndex(([name]) => !columns.has(name));
		if (unknown >= 0) {
			const name = hidden
				? `key ${unknown + 1}`
				: `"${entries[unknown]?.[0].slice(0, 50)}"`;
			yield bad(row, `${name} is not a column of this import`);
			continue;
		}
		if (
			entries.some(
				([, value]) =>
					(typeof value === "object" && value !== null
						? JSON.stringify(value).length
						: String(value).length) > maxCellLength,
			)
		) {
			throw new CsvRefused(
				row,
				`a value has more than ${maxCellLength} characters`,
			);
		}
		yield {
			row,
			values: Object.fromEntries(entries.filter(([, value]) => value !== null)),
		};
	}
}

/** The rows of `text`; a `CsvRefused` for a file that cannot be read as a whole. */
export function readRows(
	text: string,
	format: TransferFormat,
	delimiter: string,
	columns: ReadonlySet<string>,
	json: ReadonlySet<string>,
	blueprint: AnyBlueprint,
	limits: FileLimits,
	hidden: boolean,
): FileRow[] {
	return [
		...(format === "csv"
			? csvRows(text, delimiter, columns, json, blueprint, limits, hidden)
			: jsonRows(text, columns, limits, hidden)),
	];
}
