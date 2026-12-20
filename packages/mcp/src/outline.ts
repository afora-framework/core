/**
 * A JSON Schema as an outline: a line per key with its type, `?` after a key
 * that may be left out. It says the shape and little else, in about a tenth
 * of the schema. Read from the schema itself, so a key the schema gains is
 * in the outline with no list to keep.
 */

type Json = Readonly<Record<string, unknown>>;

/** The longest type kept on the line of its key. */
const WIDTH = 100;
/** The longest description given to a key whose type says little. */
const HINT = 90;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const formsOf = ({ anyOf, oneOf }: Json): readonly Json[] | undefined => {
	const forms = anyOf ?? oneOf;
	return Array.isArray(forms) ? forms.filter(isObject) : undefined;
};
/** The schema of the values of a map of names, when `schema` is one. */
const valuesOf = ({ patternProperties, additionalProperties }: Json) =>
	isObject(patternProperties)
		? Object.values(patternProperties).find(isObject)
		: isObject(additionalProperties)
			? additionalProperties
			: undefined;
const keysOf = ({ properties, required }: Json): [string, Json][] =>
	Object.entries(isObject(properties) ? properties : {}).map(
		([key, schema]) => [
			Array.isArray(required) && required.includes(key) ? key : `${key}?`,
			isObject(schema) ? schema : {},
		],
	);

/** Whether a type says little of the value, so that its description has to. */
const saysLittle = (type: string): boolean =>
	/^(?:any|string|string\[\]|\{ \[name\]: (?:any|string) \})$/.test(type);

/** The first sentence of a description, cut between words when it is long. */
function hintOf({ description }: Json): string {
	if (typeof description !== "string") return "";
	const [first = ""] = description.split(/(?<=[^g][.;]) /);
	const text = first.replace(/[.;]$/, "");
	if (text.length < 20) return "";
	const cut =
		text.length <= HINT
			? text
			: `${text.slice(0, HINT).replace(/\s+\S*$/, "")}...`;
	return `  // ${cut}`;
}

/** Names for the schemas an outline does not open: `undefined` opens it. */
export type NameOf = (schema: Json, key: string) => string | undefined;

/** The outline of `schema`, with `nameOf` in place of the parts told elsewhere. */
export function outlineOf(
	schema: unknown,
	nameOf: NameOf = () => undefined,
): string {
	/** Each part already written out, by its JSON, and the key it is under. */
	const written = new Map<string, string>();
	const hinted = new Set<string>();
	/** What the description of a key says, once. */
	const hint = (type: string, schema: Json): string => {
		const said = saysLittle(type) ? hintOf(schema) : "";
		if (hinted.has(said)) return "";
		hinted.add(said);
		return said;
	};

	/** `schema` on one line. */
	const line = (schema: Json, key = ""): string => {
		const name = nameOf(schema, key);
		if (name !== undefined) return name;
		const before = written.get(JSON.stringify(schema));
		if (before !== undefined) return `as ${before} above`;
		if (typeof schema.$ref === "string") {
			return schema.$ref.split("/").at(-1) as string;
		}
		if (schema.const !== undefined) return JSON.stringify(schema.const);
		if (Array.isArray(schema.enum)) {
			return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
		}
		const forms = formsOf(schema);
		if (forms) {
			return [...new Set(forms.map((form) => line(form, key)))].join(" | ");
		}
		if (schema.type === "array") {
			const item = line(isObject(schema.items) ? schema.items : {}, key);
			return /[ |]/.test(item) ? `(${item})[]` : `${item}[]`;
		}
		if (schema.type === "object") {
			const keys = keysOf(schema);
			const values = valuesOf(schema);
			if (keys.length === 0) {
				return `{ [name]: ${values ? line(values, key) : "any"} }`;
			}
			return `{ ${keys.map(([key, value]) => `${key}: ${line(value, key)}`).join(", ")} }`;
		}
		return typeof schema.type === "string" ? schema.type : "any";
	};

	/** `schema` on as many lines as it takes, those after the first at `pad`; a `part` of a key is not what the key names. */
	const block = (schema: Json, pad: string, key = "", part = false): string => {
		const short = line(schema, key);
		const forms = formsOf(schema);
		if (
			short.length <= WIDTH ||
			(forms?.every((form) => form.const !== undefined) ?? false)
		) {
			return short;
		}
		const inner = `${pad}  `;
		let text: string;
		const values = valuesOf(schema);
		const keys = keysOf(schema);
		if (forms) {
			text = `one of${forms
				.map((form) => {
					const type = block(form, inner, key, true);
					// A form on one line is told by its first key.
					const [first] = type.includes("\n") ? [] : keysOf(form);
					const said = first ? hint(line(first[1]), first[1]) : "";
					return `\n${pad}- ${type}${said}`;
				})
				.join("")}`;
		} else if (schema.type === "array") {
			text = `a list of ${block(isObject(schema.items) ? schema.items : {}, pad, key, true)}`;
		} else if (keys.length > 0) {
			text = `{${keys
				.map(([key, value]) => {
					const type = block(value, inner, key);
					return `\n${inner}${key}: ${type}${hint(type, value)}`;
				})
				.join("")}\n${pad}}`;
		} else if (values) {
			text = `{ [name]: ${block(values, pad, key, true)} }`;
		} else return short;
		if (key !== "" && !part) {
			written.set(JSON.stringify(schema), `\`${key.replace(/\?$/, "")}\``);
		}
		return text;
	};

	return block(isObject(schema) ? schema : {}, "");
}
