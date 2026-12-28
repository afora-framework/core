import { entriesOf, list, record, text } from "./read";

/** The limits of a schema that are said, each a number or a name. */
const LIMITS = [
	"format",
	// as an `afora.json` writes them
	"min",
	"max",
	"minLength",
	"maxLength",
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"minItems",
	"maxItems",
] as const;

/** The members of an enum, when a schema is one. */
function membersOf(schema: unknown): (string | number)[] {
	const { enum: members, anyOf } = record(schema);
	const found = Array.isArray(members)
		? members
		: list(anyOf).map((option) => record(option).const);
	const plain = found.filter(
		(member): member is string | number =>
			typeof member === "string" || typeof member === "number",
	);
	return plain.length === found.length ? plain : [];
}

/**
 * The rules of a schema: its type, limits and enum members. Its `default`,
 * `examples`, `const` and `pattern` are not read: they may hold values.
 */
export function rulesOf(schema: unknown): string[] {
	const own = record(schema);
	const members = membersOf(own);
	return [
		...LIMITS.flatMap((key) => {
			const limit = own[key];
			return typeof limit === "number" || typeof limit === "string"
				? [`${key} ${limit}`]
				: [];
		}),
		...(members.length > 0 ? [`one of ${members.join(" | ")}`] : []),
	];
}

/** The name of the type of a field. */
function typeOf(field: unknown): string {
	const own = record(field);
	switch (own.kind) {
		case "list":
			return `list of ${typeOf(own.item)}`;
		case "variant":
			return `variant by ${text(own.key) ?? "key"}`;
		case "blueprint":
			return text(own.ref) ?? "object";
		default:
			return (
				text(own.ref) ??
				text(own.name) ??
				text(record(record(own.lineage).base).ref) ??
				"value"
			);
	}
}

/** The fields under a field, each with the name that leads to it. */
function innerOf(path: string, field: unknown): [string, unknown][] {
	const own = record(field);
	if (own.kind === "list") return innerOf(`${path}[]`, own.item);
	const under =
		own.kind === "variant"
			? own.variants
			: own.kind === "blueprint"
				? own.fields
				: undefined;
	return entriesOf(under).map(([name, inner]) => [`${path}.${name}`, inner]);
}

/**
 * A line per field of `fields`, at any depth: `field input.email: Email,
 * unique`. A key that is `secret` gives its name, its type and `sensitive`,
 * and nothing else.
 */
export function fieldLines(
	prefix: string,
	fields: unknown,
	secret: (name: string, field: unknown) => boolean,
	flags: (name: string) => readonly string[] = () => [],
): string[] {
	const lines: string[] = [];
	const visit = (path: string, name: string, field: unknown): void => {
		const own = record(field);
		if (secret(name, field)) {
			lines.push(`field ${path}: ${typeOf(field)}, sensitive`);
			return;
		}
		lines.push(
			`field ${path}: ${[
				typeOf(field),
				...(own.optional === true ? ["optional"] : []),
				...(own.clearable === true ? ["clearable"] : []),
				...(own.unique === true ? ["unique"] : []),
				...flags(name),
				...(own.ref === undefined ? rulesOf(own.schema) : []),
				...(own.kind === "list" ? rulesOf(own) : []),
			]
				.filter((part, at, all) => all.indexOf(part) === at)
				.join(", ")}`,
		);
		for (const [inner, child] of innerOf(path, field)) {
			visit(inner, inner.slice(inner.lastIndexOf(".") + 1), child);
		}
	};
	for (const [name, field] of entriesOf(fields)) {
		visit(prefix === "" ? name : `${prefix}.${name}`, name, field);
	}
	return lines;
}
