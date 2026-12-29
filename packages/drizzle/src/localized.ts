/**
 * The SQL of one language of a localized field, as `"title.pt"`, over the JSON
 * column of the field: what `where`, `orderBy`, a cursor and an index share.
 */
import { jsonSchemaOf } from "@afora/core";
import {
	type Condition,
	localizedPathOf,
	prefixRangeOf,
	type RangeBound,
	type RepositoryContext,
} from "@afora/core/adapters";
import {
	and,
	type Column,
	eq,
	inArray,
	isNotNull,
	not,
	type SQL,
	sql,
} from "drizzle-orm";
import type { SqlDialect } from "./dialect";

/** What a language of a localized field holds. */
export type LanguageKind = "text" | "number" | "boolean";

type Schema = Readonly<Record<string, unknown>>;

/** The schema of `language` of `base` of `entity`, and what follows its `$ref`. */
function languageSchemaOf(
	entity: object,
	base: string,
	language: string,
): { readonly schema: Schema; readonly resolved: (schema: Schema) => Schema } {
	const document = jsonSchemaOf(entity as never) as Schema;
	const defs = (document.$defs ?? {}) as Readonly<Record<string, Schema>>;
	const resolved = (schema: Schema): Schema =>
		typeof schema.$ref === "string"
			? resolved(defs[schema.$ref.replace(/^#\/\$defs\//, "")] as Schema)
			: schema;
	const field = resolved(
		(document.properties as Readonly<Record<string, Schema>>)[base] as Schema,
	);
	const schema = (field.properties as Readonly<Record<string, Schema>>)[
		language
	] as Schema;
	return { schema, resolved };
}

/** The kind of the values of `language` of `base` of `entity`. */
export function languageKindOf(
	entity: object,
	base: string,
	language: string,
): LanguageKind {
	const { schema: declared, resolved } = languageSchemaOf(
		entity,
		base,
		language,
	);
	const of = (given: Schema): LanguageKind => {
		const schema = resolved(given);
		const branches = (schema.anyOf ?? schema.oneOf) as Schema[] | undefined;
		const kinds = branches
			? branches.filter((branch) => branch.type !== "null").map(of)
			: (
					(schema.enum as unknown[] | undefined) ??
					("const" in schema ? [schema.const] : [])
				).map((value) => typeof value);
		const [first = schema.type, ...others] = kinds as unknown[];
		if (others.some((kind) => kind !== first)) return "text";
		if (first === "boolean") return "boolean";
		return first === "number" || first === "integer" ? "number" : "text";
	};
	return of(declared);
}

/** The most characters a text of `language` of `base` may have, if it is bound. */
function languageLengthOf(
	entity: object,
	base: string,
	language: string,
): number {
	const { schema: declared, resolved } = languageSchemaOf(
		entity,
		base,
		language,
	);
	const of = (given: Schema): number => {
		const schema = resolved(given);
		const branches = (schema.anyOf ?? schema.oneOf) as Schema[] | undefined;
		if (branches)
			return Math.max(
				...branches.filter((branch) => branch.type !== "null").map(of),
			);
		const values =
			(schema.enum as unknown[] | undefined) ??
			("const" in schema ? [schema.const] : undefined);
		if (values) return Math.max(...values.map((value) => String(value).length));
		return typeof schema.maxLength === "number"
			? schema.maxLength
			: Number.POSITIVE_INFINITY;
	};
	return of(declared);
}

/** One language of a localized field of a table, to query. */
export interface LanguageField {
	/** Its value, already in the collation it is compared in. */
	readonly value: SQL;
	readonly dialect: SqlDialect;
	/** The most characters its values have; 0 for a number or a boolean. */
	length(): number;
	/** A value of a call as it is bound; `undefined` for one no row can hold. */
	readonly bind: (value: unknown) => string | number | boolean | undefined;
}

/**
 * The language `key` reads of the table of `context`, when it is one of a
 * localized field; `invalid` is called when its column does not keep JSON.
 */
export function languageFieldOf(
	context: Pick<RepositoryContext, "entity">,
	columns: Readonly<Record<string, Column>>,
	dialect: SqlDialect,
	key: string,
	invalid: (reason: string) => never,
): LanguageField | undefined {
	if (Object.hasOwn(columns, key)) return undefined;
	const path = localizedPathOf(context.entity, key);
	if (path === undefined) return undefined;
	const column = columns[path.base];
	if (column?.dataType !== "json") {
		return invalid(
			`"${key}" is read from the JSON of "${path.base}", which the table has no JSON column for.`,
		);
	}
	const kind = languageKindOf(context.entity, path.base, path.language);
	return {
		// The language is written in the statement, so that an index on it serves
		// the query: it is one the field was declared with, a BCP 47 tag, never a
		// value of a call.
		value: dialect.languageValue(column, path.language, kind),
		dialect,
		length: () =>
			kind === "text"
				? languageLengthOf(context.entity, path.base, path.language)
				: 0,
		bind: (value) => {
			if (kind === "boolean") {
				if (typeof value !== "boolean") return undefined;
				return dialect.boundBoolean(value);
			}
			if (kind === "number") {
				return typeof value === "number" && Number.isFinite(value)
					? value
					: undefined;
			}
			const text = value instanceof Date ? value.toISOString() : value;
			// Not every database holds every text (a NUL on Postgres).
			return typeof text === "string" && dialect.holdsText(text)
				? text
				: undefined;
		},
	};
}

const none = sql`1 = 0`;

/** The rows whose language is equal to one of `values`. */
function among(
	{ value, bind }: LanguageField,
	values: readonly unknown[],
): SQL {
	const bound = values
		.map(bind)
		.filter((each): each is string | number | boolean => each !== undefined);
	return bound.length > 0 ? inArray(value, bound) : none;
}

/** An end of a range of `field`. */
function end(
	{ value, bind }: LanguageField,
	side: ">" | "<",
	{ value: given, inclusive }: RangeBound,
): SQL {
	const bound = bind(given);
	return bound === undefined
		? none
		: sql`${value} ${sql.raw(inclusive ? `${side}=` : side)} ${bound}`;
}

/**
 * `condition` over `field`, as over a column: a row without the language meets
 * none. `folded` is called for a text compared regardless of case and
 * accents, of which no copy is kept.
 */
export function languageConditionOf(
	field: LanguageField,
	condition: Condition,
	folded: () => never,
): SQL {
	const { value } = field;
	switch (condition.kind) {
		case "nothing":
			return none;
		case "equal": {
			const bound = field.bind(condition.value);
			return bound === undefined ? none : eq(value, bound);
		}
		case "in":
			return among(field, condition.values);
		case "not":
			return and(isNotNull(value), not(among(field, condition.values))) as SQL;
		case "range":
			return and(
				condition.lower && end(field, ">", condition.lower),
				condition.upper && end(field, "<", condition.upper),
			) as SQL;
		default: {
			if (!condition.exact) return folded();
			if (condition.match === "startsWith") {
				const { lower, upper } = prefixRangeOf(condition.value);
				return and(
					lower && end(field, ">", lower),
					upper && end(field, "<", upper),
				) as SQL;
			}
			return field.dialect.contains(value, condition.value);
		}
	}
}
