/** The bytes Postgres keeps of an identifier; it drops the rest of a longer one. */
const POSTGRES_BYTES = 63;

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

/** An identifier as the database keeps it. */
export const storedNameOf = (name: string, postgres: boolean): string =>
	postgres ? headOf(name, POSTGRES_BYTES) : name;

/**
 * The name of the unique index of `columns`, as drizzle-kit gives it: that of
 * a key, or of (scope column, column) for a key within a scope.
 */
export const uniqueNameOf = (
	table: string,
	columns: readonly string[],
): string => `${table}_${columns.join("_")}_unique`;

/**
 * The name of the same index when another one has `uniqueNameOf`: it ends in a
 * digest of the table and the columns, and fits in what Postgres keeps.
 */
export function distinctUniqueNameOf(
	table: string,
	columns: readonly string[],
): string {
	// FNV-1a: it tells names apart, and protects nothing.
	let digest = 0x811c9dc5;
	for (const byte of new TextEncoder().encode([table, ...columns].join("\0")))
		digest = Math.imul(digest ^ byte, 0x01000193) >>> 0;
	const tail = `_${digest.toString(16).padStart(8, "0")}_unique`;
	const head = [table, ...columns].join("_");
	return `${headOf(head, POSTGRES_BYTES - tail.length)}${tail}`;
}
