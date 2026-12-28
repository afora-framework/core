/**
 * The JSON Schema of a blueprint, reduced to what the structured outputs and
 * strict tools of the API take. What is removed is told in the description of
 * its field; the blueprint still checks it on the answer.
 */
import { InvalidModelSchema } from "../exceptions";

/** A keyword taken out of the schema, and the field it was on. */
export interface RemovedKeyword {
	readonly field: string;
	readonly keyword: string;
}

/** The fields of a reduced schema that the API counts against its limits. */
export interface SchemaComplexity {
	/** Properties that are not required. */
	readonly optional: readonly string[];
	/** Schemas with `anyOf` or a list of types. */
	readonly unions: readonly string[];
}

type Schema = Record<string, unknown>;

/**
 * The keywords sent as they are. Any other is removed: told by {@link TOLD} when
 * it rules the value, silent when it does not, as an annotation.
 */
const KEPT = [
	"type",
	"enum",
	"const",
	"default",
	"title",
	"description",
	"required",
];

/** The string formats the API documents. */
const FORMATS = [
	"date-time",
	"time",
	"date",
	"duration",
	"email",
	"hostname",
	"uri",
	"ipv4",
	"ipv6",
	"uuid",
];

/** What a removed keyword says of the value, for the description. */
const TOLD: Readonly<Record<string, (value: unknown) => string | undefined>> = {
	minimum: (value) => `at least ${value}`,
	maximum: (value) => `at most ${value}`,
	exclusiveMinimum: (value) => `greater than ${value}`,
	exclusiveMaximum: (value) => `less than ${value}`,
	multipleOf: (value) => `a multiple of ${value}`,
	minLength: (value) => `at least ${value} characters`,
	maxLength: (value) => `at most ${value} characters`,
	minItems: (value) => `a list of at least ${value} items`,
	maxItems: (value) => `a list of at most ${value} items`,
	uniqueItems: (value) =>
		value === true ? "a list with no two items equal" : undefined,
	format: (value) => `in the format ${value}`,
	pattern: (value) => `a string matching the pattern ${value}`,
	not: (value) => `not ${JSON.stringify(value)}`,
	minProperties: (value) => `an object of at least ${value} keys`,
	maxProperties: (value) => `an object of at most ${value} keys`,
	propertyNames: (value) =>
		`an object whose keys match ${JSON.stringify(value)}`,
	dependentRequired: (value) =>
		`such that the keys each key needs are there: ${JSON.stringify(value)}`,
	dependentSchemas: (value) =>
		`such that each key there brings its rule: ${JSON.stringify(value)}`,
	dependencies: (value) =>
		`such that what each key depends on holds: ${JSON.stringify(value)}`,
	contains: (value) => `a list with an item matching ${JSON.stringify(value)}`,
	minContains: (value) =>
		`a list with at least ${value} items matching what it has to contain`,
	maxContains: (value) =>
		`a list with at most ${value} items matching what it has to contain`,
	if: (value) => `checked against the condition ${JSON.stringify(value)}`,
	// biome-ignore lint/suspicious/noThenProperty: the keyword of JSON Schema, and the object is never awaited
	then: (value) => `matching ${JSON.stringify(value)} when the condition holds`,
	else: (value) =>
		`matching ${JSON.stringify(value)} when the condition does not hold`,
	// A boolean for properties: every object is closed already.
	unevaluatedProperties: (value) =>
		typeof value === "boolean"
			? undefined
			: `an object whose other keys match ${JSON.stringify(value)}`,
	unevaluatedItems: (value) =>
		value === true
			? undefined
			: `a list whose other items match ${JSON.stringify(value)}`,
	contentEncoding: (value) => `encoded as ${value}`,
	contentMediaType: (value) => `content of the type ${value}`,
	contentSchema: (value) => `content matching ${JSON.stringify(value)}`,
};

/** The largest bound of a `{n,m}` sent: the documentation gives no number. */
const MOST_REPEATED = 100;

const nameOf = (field: string) => field || "(root)";

const refused = (field: string, why: string) =>
	new InvalidModelSchema({
		source: "anthropicModel",
		details: {
			reason: `The field "${nameOf(field)}" ${why}, which the API cannot take.`,
		},
	});

/**
 * Whether `pattern` uses lookaround, a backreference, a word boundary or a
 * large quantifier.
 */
function unsupportedPattern(pattern: string): boolean {
	// The escapes one by one, so that `\\b`, a backslash and a b, is not `\b`.
	for (const [found, least, most] of pattern.matchAll(
		/\\.|\(\?<?[=!]|\{(\d+)(?:,(\d*))?\}/gs,
	)) {
		if (found.startsWith("(") || /^\\([1-9bBk])/.test(found)) return true;
		if (Math.max(Number(least ?? 0), Number(most ?? 0)) > MOST_REPEATED) {
			return true;
		}
	}
	return false;
}

const isSchema = (value: unknown): value is Schema =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `#/$defs/a/b` read in `root`. */
function targetOf(root: Schema, ref: string): unknown {
	let target: unknown = root;
	for (const part of ref.slice(2).split("/")) {
		const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
		target =
			isSchema(target) && Object.hasOwn(target, key) ? target[key] : undefined;
	}
	return target;
}

/**
 * `schema` as the API takes it, and what was removed from it.
 *
 * @throws {@link InvalidModelSchema} naming the field, for what cannot be
 * reduced: a reference that is recursive, dynamic or to anything but a part of
 * `schema`, open keys, any value, a tuple, an `enum` or `const` of objects or
 * lists, an `allOf` of more than one schema.
 */
export function reduceSchema(schema: object): {
	readonly schema: object;
	readonly removed: readonly RemovedKeyword[];
} {
	const root = schema as Schema;
	const removed: RemovedKeyword[] = [];

	function reduce(
		given: unknown,
		field: string,
		refs: readonly string[],
	): Schema {
		if (!isSchema(given)) throw refused(field, "takes any value");
		const { $ref, allOf, ...own } = given;
		if ("$dynamicRef" in own) {
			throw refused(field, "has a dynamic reference");
		}
		if ($ref !== undefined) {
			if (typeof $ref !== "string" || !$ref.startsWith("#")) {
				throw refused(field, "refers to another document");
			}
			if ($ref === "#" || refs.includes($ref)) {
				throw refused(field, "is recursive");
			}
			const target = $ref.startsWith("#/") ? targetOf(root, $ref) : undefined;
			if (!isSchema(target)) {
				throw refused(field, "has a reference to no part of the schema");
			}
			return reduce({ ...target, ...own }, field, [...refs, $ref]);
		}
		if (allOf !== undefined) {
			if (!Array.isArray(allOf) || allOf.length !== 1) {
				throw refused(field, "has an `allOf` of more than one schema");
			}
			return reduce({ ...own, ...(allOf[0] as Schema) }, field, refs);
		}
		if (own.nullable === true) {
			const { nullable, ...rest } = own;
			const { type, description } = rest;
			if (type !== undefined && !("enum" in rest) && !("const" in rest)) {
				return reduce({ ...rest, type: [type, "null"].flat() }, field, refs);
			}
			delete rest.description;
			return reduce(
				{
					anyOf: [rest, { type: "null" }],
					...(description === undefined ? {} : { description }),
				},
				field,
				refs,
			);
		}

		const values = [own.const, ...[own.enum ?? []].flat()];
		if (values.some((value) => typeof value === "object" && value !== null)) {
			throw refused(field, "has an `enum` or `const` of objects or lists");
		}

		const out: Schema = {};
		const told: string[] = [];
		const remove = (keyword: string, value: unknown) => {
			const say = Object.hasOwn(TOLD, keyword)
				? TOLD[keyword]?.(value)
				: undefined;
			if (say === undefined) return;
			removed.push({ field: nameOf(field), keyword });
			told.push(`Must be ${say}.`);
		};

		const union = own.anyOf ?? own.oneOf;
		for (const [keyword, value] of Object.entries(own)) {
			if (KEPT.includes(keyword)) out[keyword] = value;
			else if (keyword === "minItems" && (value === 0 || value === 1)) {
				out[keyword] = value;
			} else if (keyword === "format" && FORMATS.includes(value as string)) {
				out[keyword] = value;
			} else if (
				keyword === "pattern" &&
				!unsupportedPattern(value as string)
			) {
				out[keyword] = value;
			} else remove(keyword, value);
		}

		const types = [own.type].flat();
		if (Array.isArray(union)) {
			// `anyOf` takes no `type` nor `properties` beside it.
			const { type, ...rest } = out;
			const beside = ["properties", "items", "additionalProperties"];
			if (beside.some((keyword) => keyword in own) || "required" in rest) {
				throw refused(field, "mixes a union with an object or a list");
			}
			delete out.type;
			out.anyOf = union.map((branch) =>
				reduce(
					type === undefined || (isSchema(branch) && "type" in branch)
						? branch
						: { type, ...(branch as Schema) },
					field,
					refs,
				),
			);
		} else if (types.includes("object") || "properties" in own) {
			const { properties, additionalProperties } = own;
			if (
				"patternProperties" in own ||
				(additionalProperties !== undefined &&
					additionalProperties !== false) ||
				(properties === undefined && additionalProperties !== false)
			) {
				throw refused(field, "has keys that are not declared");
			}
			out.properties = Object.fromEntries(
				Object.entries((properties ?? {}) as Schema).map(([key, value]) => [
					key,
					reduce(value, field ? `${field}.${key}` : key, refs),
				]),
			);
			out.additionalProperties = false;
		} else if (types.includes("array")) {
			if ("prefixItems" in own || Array.isArray(own.items)) {
				throw refused(field, "is a tuple");
			}
			out.items = reduce(own.items, `${field}[]`, refs);
		} else if (
			own.type === undefined &&
			own.enum === undefined &&
			own.const === undefined
		) {
			throw refused(field, "takes any value");
		}

		if (told.length > 0) {
			const before = String(out.description ?? "").replace(/\.?\s*$/, "");
			out.description = [before && `${before}.`, ...told]
				.filter(Boolean)
				.join(" ");
		}
		return out;
	}

	return { schema: reduce(root, "", []), removed };
}

/** What `schema`, already reduced, counts against the limits of the API. */
export function complexityOf(schema: object): SchemaComplexity {
	const optional: string[] = [];
	const unions: string[] = [];
	function walk(given: Schema, field: string): void {
		const { anyOf, type, properties, items, required = [] } = given;
		if (anyOf !== undefined || Array.isArray(type)) unions.push(nameOf(field));
		for (const branch of (anyOf ?? []) as Schema[]) walk(branch, field);
		for (const [key, value] of Object.entries((properties ?? {}) as Schema)) {
			const path = field ? `${field}.${key}` : key;
			if (!(required as string[]).includes(key)) optional.push(path);
			walk(value as Schema, path);
		}
		if (items !== undefined) walk(items as Schema, `${field}[]`);
	}
	walk(schema as Schema, "");
	return { optional, unions };
}

/**
 * The version of the Claude model an id names, `5.6` for `claude-opus-5-6`;
 * `undefined` when the id does not say it.
 */
export function generationOf(id: string): number | undefined {
	if (id === "claude-mythos-preview") return 5;
	const found =
		/^claude-(?:opus|sonnet|haiku|fable|mythos)-(\d)(?:-(\d))?(?:-\d{8})?$/.exec(
			id,
		) ??
		/^claude-(\d)(?:-(\d))?-(?:opus|sonnet|haiku)(?:-\d{8}|-latest)?$/.exec(id);
	return found ? Number(`${found[1]}.${found[2] ?? 0}`) : undefined;
}
