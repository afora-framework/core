/**
 * The shape of what is stored, with the values taken out: the columns and
 * attributes, the kind of what each holds, the patterns of the keys, and the
 * claims of the tokens.
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const DATE = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;
const HEX = /\b[0-9a-f]{64}\b/g;
const SECRET = /(?<![\w-])[\w-]{43}(?![\w-])/g;

/** A text with what changes from one run to the next replaced by its kind. */
export const patternOf = (text: string) =>
	text
		.replaceAll(UUID, "<uuid>")
		.replaceAll(DATE, "<date>")
		.replaceAll(HEX, "<hex64>")
		.replaceAll(SECRET, "<base64url43>");

/** What a stored value is, without what it says. */
export function kindOf(value: unknown): unknown {
	if (value === null) return "null";
	if (typeof value !== "string") {
		if (typeof value !== "object") return typeof value;
		if (Array.isArray(value)) return [merge(value.map(kindOf))];
		return Object.fromEntries(
			Object.entries(value as object)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([key, each]) => [key, kindOf(each)]),
		);
	}
	if (/^[[{]/.test(value)) {
		try {
			return { json: kindOf(JSON.parse(value)) };
		} catch {}
	}
	if (value.startsWith("$argon2"))
		return value.split("$").slice(0, 4).join("$");
	if (value.startsWith("afora:enc:"))
		return `${value.split(":").slice(0, 3).join(":")}:<key>:<cipher>`;
	if (value.startsWith("whsec_")) return "whsec_<base64>";
	const pattern = patternOf(value);
	return /^<\w+>$/.test(pattern) ? pattern : "string";
}

/** The kinds found in one place, each once, in a stable order. */
export function merge(kinds: readonly unknown[]): unknown {
	const found = [...new Set(kinds.map((kind) => JSON.stringify(kind)))].sort();
	const each = found.map((kind) => JSON.parse(kind));
	return each.length === 1 ? each[0] : { oneOf: each };
}

/** The keys of some rows, each with the kinds it was found to hold. */
function columnsOf(rows: readonly Record<string, unknown>[]) {
	const names = [...new Set(rows.flatMap(Object.keys))].sort();
	return Object.fromEntries(
		names.map((name) => [
			name,
			merge(rows.filter((row) => name in row).map((row) => kindOf(row[name]))),
		]),
	);
}

/** The tables of a SQL dump: their statements and what each column holds. */
export function sqlShape(dump: {
	readonly ddl: readonly string[];
	readonly after?: readonly string[];
	readonly rows: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}) {
	const internal = /_(data|idx|content|docsize|config)$|^sqlite_/;
	return {
		ddl: [...dump.ddl, ...(dump.after ?? [])].sort(),
		tables: Object.fromEntries(
			Object.entries(dump.rows)
				.filter(([table]) => !internal.test(table))
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([table, rows]) => [table, columnsOf(rows)]),
		),
	};
}

/** The items of a DynamoDB dump, by the pattern of their keys. */
export function dynamoShape(dump: {
	readonly items: readonly Record<string, unknown>[];
}) {
	const groups = new Map<string, Record<string, unknown>[]>();
	for (const item of dump.items) {
		const text = (name: string) =>
			patternOf((item[name] as { S?: string } | undefined)?.S ?? "");
		// What names the item: its partition up to the values, and its sort key.
		const [prefix, entity] = text("pk").split("#");
		const sort = text("sk");
		const key = `${prefix}#${entity} / ${/^<\w+>$/.test(sort) ? sort : sort.split("#")[0]}`;
		let group = groups.get(key);
		if (!group) {
			group = [];
			groups.set(key, group);
		}
		group.push(
			Object.fromEntries(
				Object.entries(item).map(([name, attribute]) => [
					name,
					attributeOf(attribute as Record<string, unknown>),
				]),
			),
		);
	}
	return Object.fromEntries(
		[...groups]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, items]) => [key, columnsOf(items)]),
	);
}

/** An AttributeValue as its type and what it holds. */
function attributeOf(attribute: Record<string, unknown>): unknown {
	const [type, value] = Object.entries(attribute)[0] ?? ["", ""];
	if (type === "M")
		return Object.fromEntries(
			Object.entries(value as object).map(([name, each]) => [
				name,
				attributeOf(each as Record<string, unknown>),
			]),
		);
	if (type === "L")
		return (value as Record<string, unknown>[]).map(attributeOf);
	// A number stays apart from the text of one.
	return type === "S" ? value : `<${type}>`;
}

const decoded = (part: string) =>
	JSON.parse(Buffer.from(part, "base64url").toString());

/** The header and the claim names of a token, its values out. */
export function tokenShape(token: string) {
	const [header = "", claims = ""] = token.split(".");
	return {
		header: decoded(header),
		claims: Object.keys(decoded(claims)).sort(),
	};
}

/** The keys of a cursor. */
export const cursorShape = (cursor: string) => kindOf(decoded(cursor));

/** Where two shapes differ, one line each. */
export function differences(
	before: unknown,
	after: unknown,
	path = "",
): string[] {
	if (JSON.stringify(before) === JSON.stringify(after)) return [];
	const object = (value: unknown) =>
		typeof value === "object" && value !== null;
	if (!object(before) || !object(after))
		return [
			`${path}: ${JSON.stringify(before) ?? "absent"} is now ${JSON.stringify(after) ?? "absent"}`,
		];
	const names = new Set([
		...Object.keys(before as object),
		...Object.keys(after as object),
	]);
	return [...names].flatMap((name) =>
		differences(
			(before as Record<string, unknown>)[name],
			(after as Record<string, unknown>)[name],
			path ? `${path}.${name}` : name,
		),
	);
}
