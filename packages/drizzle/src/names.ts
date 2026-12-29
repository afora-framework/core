/** The bytes Postgres keeps of an identifier; it drops the rest of a longer one. */
export const POSTGRES_BYTES = 63;

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** The first characters of `text` that fit in `limit` bytes. */
export function headOf(text: string, limit: number): string {
	if (bytesOf(text) <= limit) return text;
	let head = "";
	let size = 0;
	for (const char of text) {
		size += bytesOf(char);
		if (size > limit) break;
		head += char;
	}
	return head;
}

/**
 * The name of the unique index of `columns`, as drizzle-kit gives it: that of
 * a key, or of (scope column, column) for a key within a scope.
 */
export const uniqueNameOf = (
	table: string,
	columns: readonly string[],
): string => `${table}_${columns.join("_")}_unique`;

/** A digest of `text` in eight digits. FNV-1a: it tells names apart, and protects nothing. */
function digestOf(text: string): string {
	let digest = 0x811c9dc5;
	for (const byte of new TextEncoder().encode(text))
		digest = Math.imul(digest ^ byte, 0x01000193) >>> 0;
	return digest.toString(16).padStart(8, "0");
}

/**
 * The name of the same index when another one has `uniqueNameOf`: it ends in a
 * digest of the table and the columns, and fits in what Postgres keeps.
 */
export function distinctUniqueNameOf(
	table: string,
	columns: readonly string[],
): string {
	const tail = `_${digestOf([table, ...columns].join("\0"))}_unique`;
	const head = [table, ...columns].join("_");
	return `${headOf(head, POSTGRES_BYTES - tail.length)}${tail}`;
}

/**
 * `name` in at most `limit` characters, for a database that refuses a longer one
 * instead of cutting it: its start, then a digest of all of it.
 */
export function fittedNameOf(name: string, limit: number): string {
	const characters = [...name];
	if (characters.length <= limit) return name;
	const tail = `_${digestOf(name)}`;
	return `${characters.slice(0, limit - tail.length).join("")}${tail}`;
}
