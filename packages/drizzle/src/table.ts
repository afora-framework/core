import {
	EntityIdStrategy,
	EntitySettings,
	EntityUniqueKeys,
	InvalidRepositoryDeclaration,
	isEntityClass,
	jsonSchemaOf,
} from "@afora/core";
import {
	ENTITY_IDENTITY_KEYS,
	localizedPathOf,
	orderKindOf,
} from "@afora/core/adapters";
import { and, ColumnBuilder, is } from "drizzle-orm";
import type { MySqlTableWithColumns } from "drizzle-orm/mysql-core";
import type { PgTableWithColumns } from "drizzle-orm/pg-core";
import type { SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import {
	type Builder,
	dialectNamed,
	type SqlDialect,
	type TextShape,
} from "./dialect";
import type { KeyGroup, KeyShape, TextLengths } from "./dialect/mysql";
import { foldedNameOf, unfilledOf } from "./folded";
import { languageKindOf } from "./localized";
import { pendingNameOf, snakeCaseOf } from "./migrate";
import { uniqueNameOf } from "./names";
import { entityNameOf } from "./provider";
import { scopeOfTable, searchOfTable, textOfTable } from "./scope-registry";
import { searchNameOf, wordsNameOf } from "./words";

/**
 * The SQL dialects `drizzleTableOf` builds a table for. `"mysql"` is MySQL and
 * MariaDB, and is experimental.
 */
export type DrizzleDialect = "sqlite" | "postgres" | "mysql";

/** A repository index, as `repositoryOf({ indexes })` declares it. */
export interface DrizzleTableIndex {
	/** The keys the query matches by equality, at least one. */
	readonly where: readonly string[];
	/** The key the rows are read in order of. */
	readonly orderBy?: string;
	/** A key of the option `text`: the index is on its folded text. @experimental */
	readonly startsWith?: string;
	/**
	 * The keys `search` looks for words in. Each has a nullable text column
	 * more, `<column>_words`, where the provider keeps them, with a full-text
	 * index over all: a GIN one on Postgres and, on SQLite, an FTS5 table that
	 * `createTables` and `app.migrate` make.
	 *
	 * @experimental
	 */
	readonly search?: readonly string[];
	/** The language of the keys of `search`, for Postgres. @experimental */
	readonly language?: string;
}

/**
 * A column of the table as given in `overrides`: a Drizzle column of the
 * dialect, which replaces the derived one, or `{ name }`, the SQL name of
 * the derived one.
 */
export type DrizzleColumnOverride =
	| { readonly name: string }
	// biome-ignore lint/suspicious/noExplicitAny: a column builder of any dialect
	| ColumnBuilder<any, any, any, any>;

export interface DrizzleTableOptions<Dialect extends DrizzleDialect> {
	readonly dialect: Dialect;
	/** The SQL name of the table. Defaults to the name of the entity in snake_case (`BlogPost`: `blog_post`). */
	readonly name?: string;
	/** Columns by key, for an existing database: a SQL name, or a Drizzle column of your own. */
	readonly overrides?: Readonly<Record<string, DrizzleColumnOverride>>;
	/**
	 * The indexes of the repository (its `indexes` option): each one an SQL
	 * index named `<table>_<name in snake_case>` on its `where` keys, then
	 * its `orderBy` key.
	 */
	readonly indexes?: Readonly<Record<string, DrizzleTableIndex>>;
	/**
	 * The keys of the option `text` of the repository. Each has a nullable
	 * text column more, `<column>_folded`, where the provider keeps its text
	 * without case and accents, and an index on the rows that lack it, empty
	 * once `app.migrate({ mode: "apply" })` filled them.
	 *
	 * @experimental
	 */
	readonly text?: readonly string[];
	/**
	 * The key of the `scope` of the repository, when it has one. Each unique
	 * key of the entity other than the id and the scope key itself is then
	 * unique together with it, as a unique index on both columns
	 * (`<table>_<scope column>_<column>_unique`), instead of alone; the id
	 * stays unique in the whole table. Without `scope` nothing changes.
	 */
	readonly scope?: string;
	/**
	 * The SQL name of the column of the schema version, for an entity
	 * declared with `schemaVersion`. Defaults to `schema_version`, as the
	 * provider does (`schemaVersionColumn`).
	 */
	readonly schemaVersionColumn?: string;
}

/** The table `drizzleTableOf` gives, by dialect. */
export type DrizzleTableOf<Dialect extends DrizzleDialect> =
	Dialect extends "postgres"
		? // biome-ignore lint/suspicious/noExplicitAny: the columns are known at runtime
			PgTableWithColumns<any>
		: Dialect extends "mysql"
			? // biome-ignore lint/suspicious/noExplicitAny: the columns are known at runtime
				MySqlTableWithColumns<any>
			: // biome-ignore lint/suspicious/noExplicitAny: the columns are known at runtime
				SQLiteTableWithColumns<any>;

/** What a key is stored as. */
export type ColumnKind = "text" | "integer" | "real" | "boolean" | "json";

type Schema = Readonly<Record<string, unknown>>;

const SOURCE = "drizzleTableOf";

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: SOURCE,
		details: { reason },
	});
}

const isObject = (value: unknown): value is Schema =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The SQL name a column builder was given. */
const sqlNameOf = (column: Builder): string => column.config.name;

/** The kind of a JSON value, for `const` and `enum`. */
function kindOfValue(value: unknown): ColumnKind {
	if (typeof value === "string") return "text";
	if (typeof value === "boolean") return "boolean";
	if (typeof value === "number")
		return Number.isInteger(value) ? "integer" : "real";
	return "json";
}

/** One kind for all of `kinds`: the scalar they share, JSON otherwise. */
function joined(
	kinds: readonly (ColumnKind | undefined)[],
): ColumnKind | undefined {
	if (kinds.includes(undefined)) return undefined;
	const [first] = kinds;
	if (first === undefined) return "json";
	if (kinds.every((kind) => kind === first)) return first;
	if (kinds.every((kind) => kind === "integer" || kind === "real"))
		return "real";
	return "json";
}

/**
 * What a value of `schema` (a JSON Schema of `jsonSchemaOf`) is stored as:
 * a string as text, an integer as an integer, a number as a real, a boolean
 * as a boolean and anything else (objects, lists, variants, any JSON) as
 * JSON. A binary value (a file) has no SQL mapping: `undefined`.
 */
function kindOf(
	schema: Schema,
	defs: Readonly<Record<string, Schema>>,
	seen: ReadonlySet<string> = new Set(),
): ColumnKind | undefined {
	const ref = schema.$ref;
	if (typeof ref === "string") {
		const name = ref.replace(/^#\/\$defs\//, "");
		const def = defs[name];
		if (def === undefined || seen.has(name)) return "json";
		return kindOf(def, defs, new Set([...seen, name]));
	}
	if (schema.format === "binary") return undefined;
	if ("const" in schema) return kindOfValue(schema.const);
	if (Array.isArray(schema.enum)) return joined(schema.enum.map(kindOfValue));
	for (const combinator of ["oneOf", "anyOf"] as const) {
		const branches = schema[combinator];
		if (Array.isArray(branches)) {
			return joined(
				branches.map((branch) =>
					isObject(branch) ? kindOf(branch, defs, seen) : "json",
				),
			);
		}
	}
	const types = (
		Array.isArray(schema.type) ? schema.type : [schema.type]
	).filter((type) => type !== "null" && type !== undefined);
	return joined(types.map(kindOfType));
}

/** The kind of a JSON Schema `type`; `undefined` for one that is not JSON (`bigint`). */
function kindOfType(type: unknown): ColumnKind | undefined {
	switch (type) {
		case "string":
			return "text";
		case "integer":
			return "integer";
		case "number":
			return "real";
		case "boolean":
			return "boolean";
		case "object":
		case "array":
			return "json";
		default:
			return undefined;
	}
}

/** The characters of the longest of `values`, when all of them are texts. */
const longestOf = (values: readonly unknown[]): number | undefined =>
	values.every((value) => typeof value === "string")
		? Math.max(0, ...values.map((value) => [...(value as string)].length))
		: undefined;

/**
 * The format and the longest length of a string of `schema`, and that of the
 * longest of its choices (`enumOf`), through a
 * reference and the one branch of a union that is not `null`.
 */
function stringShapeOf(
	schema: Schema,
	defs: Readonly<Record<string, Schema>>,
	seen: ReadonlySet<string> = new Set(),
): {
	readonly format?: string;
	readonly maxLength?: number;
	readonly choices?: number;
} {
	const ref = schema.$ref;
	if (typeof ref === "string") {
		const name = ref.replace(/^#\/\$defs\//, "");
		const def = defs[name];
		return def === undefined || seen.has(name)
			? {}
			: stringShapeOf(def, defs, new Set([...seen, name]));
	}
	const branches = schema.anyOf ?? schema.oneOf;
	if (Array.isArray(branches)) {
		const [only, more] = branches.filter(
			(branch) => !isObject(branch) || branch.type !== "null",
		);
		return more === undefined && isObject(only)
			? stringShapeOf(only, defs, seen)
			: {};
	}
	return {
		...(typeof schema.format === "string" ? { format: schema.format } : {}),
		...(typeof schema.maxLength === "number"
			? { maxLength: schema.maxLength }
			: {}),
		...(Array.isArray(schema.enum) && longestOf(schema.enum) !== undefined
			? { choices: longestOf(schema.enum) as number }
			: {}),
	};
}

/** The entity class a field of a blueprint holds (by reference), if any. */
function referencedEntityOf(field: unknown): object | undefined {
	if (isEntityClass(field)) return field as object;
	const record = isObject(field) ? field.record : undefined;
	return isEntityClass(record) ? (record as object) : undefined;
}

/**
 * The Drizzle table of `entity` in `options.dialect`, by the mapping rules of
 * the provider: a column per stored key, named as the key (`overrides` gives
 * another SQL name, or a column of your own); the `id` primary key (an
 * integer the database assigns for `Serial`: `AUTOINCREMENT` on SQLite, an
 * identity on Postgres); `createdAt`, `updatedAt`, `deletedAt`, `version`
 * (versioned) and `expiresAt` (`expires: { after }`) as the entity has
 * them; strings and dates as `text`, integers as `integer` (`bigint` on
 * Postgres), numbers as `real` (`doublePrecision`), booleans as
 * `integer({ mode: "boolean" })` (`boolean`), nested records, lists and
 * variants as JSON (`text({ mode: "json" })`, `jsonb`), and a nested entity
 * as the column of its id; a key of `encrypted` as `text`, whatever it
 * holds; `NOT NULL` unless the key is optional; unique keys
 * `.unique()`; `schema_version` for an entity with `schemaVersion`; an
 * index for each of `options.indexes`; and a column of folded text for each
 * key of `options.text`.
 *
 * On MySQL and MariaDB (`"mysql"`), a string is a `varchar` when it is indexed,
 * an `enumOf` or at most 255 characters long, else a `longtext`, both compared byte for
 * byte; a date and time is a `datetime(3)`, in UTC, and a date a
 * `varchar(10)`; integers are `bigint`, numbers `double` and the rest `json`.
 * `search`, an index on a localized field and an index over 3072 bytes are
 * refused.
 *
 * @throws {@link InvalidRepositoryDeclaration} when `entity` is not an
 * entity, a key has no SQL mapping (a file) and no override, or an override
 * or an index names a key the table does not have.
 */
export function drizzleTableOf<Dialect extends DrizzleDialect>(
	entity: object,
	options: DrizzleTableOptions<Dialect>,
): DrizzleTableOf<Dialect> {
	if (!isEntityClass(entity))
		invalid("Expected an entity class, made by entityOf.");
	if (!isObject(options))
		invalid('Expected options, e.g. { dialect: "sqlite" }.');
	const own: SqlDialect =
		dialectNamed(options.dialect) ??
		invalid('Expected dialect to be "sqlite", "postgres" or "mysql".');
	const entityName = entityNameOf(entity);
	const tableName = options.name ?? snakeCaseOf(entityName);
	if (typeof tableName !== "string" || tableName.length === 0)
		invalid("Expected name to be a non-empty string.");
	const overrides = options.overrides ?? {};
	if (!isObject(overrides)) invalid("Expected overrides to be an object.");

	const typed = entity as {
		readonly blueprint?: {
			readonly properties?: Readonly<Record<string, unknown>>;
		};
		readonly [EntityIdStrategy]?: { readonly generatedBy?: string };
		readonly [EntityUniqueKeys]?: readonly string[];
		readonly [EntitySettings]?: {
			readonly schemaVersioned?: boolean;
			readonly encryption?: { readonly keys: ReadonlySet<string> };
		};
	};
	const document = jsonSchemaOf(entity as never) as Schema;
	const properties = (document.properties ?? {}) as Readonly<
		Record<string, Schema>
	>;
	const defs = (document.$defs ?? {}) as Readonly<Record<string, Schema>>;
	const required = new Set(
		Array.isArray(document.required) ? (document.required as string[]) : [],
	);
	const fields = typed.blueprint?.properties ?? {};
	const unique = new Set(typed[EntityUniqueKeys] ?? []);
	const scope = options.scope;
	if (scope !== undefined && !(scope in properties))
		invalid(`The scope "${scope}" is not a key of ${entityName}.`);
	/** Whether the uniqueness of `key` holds within the scope, not in the table. */
	const scoped = (key: string) =>
		scope !== undefined && key !== "id" && key !== scope;
	const identity = new Set<string>(ENTITY_IDENTITY_KEYS);
	const serial = typed[EntityIdStrategy]?.generatedBy === "database";
	/** Whether what is stored of `key` is a text made by the cipher, whatever it holds. */
	const isEncrypted = (key: string): boolean =>
		typed[EntitySettings]?.encryption?.keys.has(key) === true;

	/** The schema of what `key` stores: of the id of the entity it references, or its own. */
	const storedSchemaOf = (key: string, schema: Schema): Schema | undefined => {
		if (referencedEntityOf(fields[key]) === undefined) return schema;
		const ref = typeof schema.$ref === "string" ? schema.$ref : undefined;
		const def = ref ? defs[ref.replace(/^#\/\$defs\//, "")] : undefined;
		return (def?.properties as Record<string, Schema> | undefined)?.id;
	};
	/** The kind of `key`: of the id of the entity it references, or of its value. */
	const kindOfKey = (key: string, schema: Schema): ColumnKind | undefined => {
		if (isEncrypted(key)) return "text";
		const stored = storedSchemaOf(key, schema);
		return stored ? kindOf(stored, defs) : "text";
	};
	const lengths: TextLengths | undefined = own.textLengths?.(
		...sizedOf(),
		invalid,
	);
	/** What the column of the string `key` is made from. */
	const textShapeOf = (key: string, schema: Schema): TextShape =>
		isEncrypted(key)
			? {}
			: {
					format: stringShapeOf(storedSchemaOf(key, schema) ?? {}, defs).format,
					length: lengths?.columns.get(key),
				};

	/**
	 * What the lengths of the text columns depend on: what each key holds, the
	 * keys that are indexed and those indexed together. What is wrong of the
	 * options is refused further down.
	 */
	function sizedOf(): [Map<string, KeyShape>, Set<string>, KeyGroup[]] {
		const shapes = new Map<string, KeyShape>();
		const listed = new Set<string>(["id"]);
		const groups: KeyGroup[] = [];
		for (const [key, schema] of Object.entries(properties)) {
			const override = overrides[key];
			if (override !== undefined && is(override, ColumnBuilder)) {
				const { config } = override as unknown as {
					readonly config: { readonly length?: number };
				};
				const { length } = config;
				shapes.set(
					key,
					length === undefined
						? { kind: undefined }
						: { kind: "text", maxLength: length },
				);
				if (length !== undefined) listed.add(key);
				continue;
			}
			const stored = storedSchemaOf(key, schema) ?? {};
			const kind = kindOfKey(key, schema);
			shapes.set(key, {
				kind: key === "id" && kind === "json" ? "text" : kind,
				encrypted: isEncrypted(key),
				...stringShapeOf(stored, defs),
			});
			if (referencedEntityOf(fields[key]) !== undefined) listed.add(key);
		}
		if (scope !== undefined) listed.add(scope);
		for (const key of unique) {
			if (!shapes.has(key)) continue;
			listed.add(key);
			groups.push({
				name: `The unique key "${key}"`,
				keys: scoped(key) ? [scope as string, key] : [key],
			});
		}
		for (const [name, index] of Object.entries(options.indexes ?? {})) {
			if (!isObject(index) || index.search !== undefined) continue;
			const where = Array.isArray(index.where) ? index.where : [];
			const keys = [...where, index.orderBy].filter(
				(key): key is string => typeof key === "string" && shapes.has(key),
			);
			const { startsWith } = index as { startsWith?: unknown };
			for (const key of keys) listed.add(key);
			groups.push({ name: `The index "${name}"`, keys });
			if (typeof startsWith === "string" && shapes.has(startsWith)) {
				listed.add(startsWith);
				groups.push({ name: `The index "${name}"`, keys, startsWith });
			}
		}
		return [shapes, listed, groups];
	}

	const columns: Record<string, Builder> = {};
	/** The column of `key`: its override, or `derive` with its SQL name. */
	const declare = (
		key: string,
		name: string,
		derive: (name: string) => Builder,
	) => {
		const override = overrides[key];
		if (override === undefined) {
			columns[key] = derive(name);
		} else if (is(override, ColumnBuilder)) {
			columns[key] = override;
		} else {
			const renamed = isObject(override) ? override.name : undefined;
			if (typeof renamed !== "string" || renamed.length === 0) {
				invalid(
					`The override of "${key}" must be a Drizzle column or { name } with its SQL name.`,
				);
			}
			columns[key] = derive(renamed);
		}
	};

	for (const [key, schema] of Object.entries(properties)) {
		declare(key, key, (name) => {
			if (key === "id") {
				if (serial) return own.serialColumn(name);
				const kind = kindOf(schema, defs) ?? "text";
				return own
					.column(
						kind === "json" ? "text" : kind,
						name,
						textShapeOf(key, schema),
					)
					.primaryKey();
			}
			const kind = kindOfKey(key, schema);
			if (kind === undefined) {
				return invalid(
					`"${key}" of ${entityName} has no SQL mapping (its value is not JSON): give it a column in overrides.`,
				);
			}
			let column = own.column(kind, name, textShapeOf(key, schema));
			// Always written: createdAt, version; the other identity keys and
			// expiresAt may be missing, and so may an optional key.
			const notNull =
				key === "createdAt" ||
				key === "version" ||
				(!identity.has(key) && schema.readOnly !== true && required.has(key));
			if (notNull) column = column.notNull();
			if (unique.has(key) && !scoped(key)) {
				// Named only where the usual name is too long for the database.
				const usual = uniqueNameOf(tableName, [name]);
				const made = own.madeName(usual);
				column = made === usual ? column.unique() : column.unique(made);
			}
			return column;
		});
	}

	if (typed[EntitySettings]?.schemaVersioned === true) {
		const key = "schemaVersion";
		if (key in properties)
			invalid(
				`${entityName} declares "${key}" and a schema version, whose column the table keeps under that key: rename the key.`,
			);
		declare(key, options.schemaVersionColumn ?? "schema_version", (name) =>
			own.column("integer", name),
		);
	}

	for (const key of Object.keys(overrides)) {
		if (!(key in columns))
			invalid(`The override of "${key}" is not a key of ${entityName}.`);
		if (
			unique.has(key) &&
			scoped(key) &&
			(overrides[key] as { config?: { isUnique?: boolean } }).config
				?.isUnique === true
		)
			invalid(
				`The override of "${key}" is unique in the whole table, but ${entityName} is scoped by "${scope}": leave it without .unique(), its unique index is on ("${scope}", "${key}").`,
			);
	}

	const text = options.text ?? [];
	if (!Array.isArray(text))
		invalid("Expected text to be a list of keys of the entity.");
	/** The key of the folded column of each key of `text`. */
	const folded = new Map<string, string>();
	for (const key of text as readonly string[]) {
		if (!Object.hasOwn(properties, key))
			invalid(`text names "${String(key)}", not a key of ${entityName}.`);
		if (orderKindOf(entity as never, key) !== "text")
			invalid(`text names "${key}", which does not hold a text.`);
		if (
			(
				entity as unknown as { options: { sensitive: readonly string[] } }
			).options.sensitive.includes(key)
		)
			invalid(`text names "${key}", which is sensitive.`);
		const name = foldedNameOf(sqlNameOf(columns[key]) || key);
		if (
			name in columns ||
			Object.values(columns).some((column) => sqlNameOf(column) === name)
		)
			invalid(
				`"${key}" of ${entityName} keeps its folded text in the column "${name}", which another key has: rename that key, or give one of the two columns another name in overrides.`,
			);
		folded.set(key, name);
	}
	for (const [key, name] of folded)
		columns[name] = own.column("text", name, {
			length: lengths?.folded.get(key),
		});

	/** The key of the generated column of the pending rows of each folded one. */
	const pendingColumns = new Map<string, string>();
	for (const [key, name] of own.pendingColumn ? folded : []) {
		const made = own.madeName(`${name}_pending`);
		if (
			made in columns ||
			Object.values(columns).some((column) => sqlNameOf(column) === made)
		)
			invalid(
				`"${key}" of ${entityName} marks its rows to fill in the column "${made}", which another key has: rename that key, or give one of the two columns another name in overrides.`,
			);
		columns[made] = own.pendingColumn?.(
			made,
			sqlNameOf(columns[key]) || key,
			name,
		);
		pendingColumns.set(name, made);
	}

	const declaredAll = Object.entries(options.indexes ?? {});
	const isSearch = ([, index]: (typeof declaredAll)[number]) =>
		isObject(index) && index.search !== undefined;
	const [searching, another] = declaredAll.filter(isSearch);
	if (another !== undefined)
		invalid(
			`The indexes "${searching?.[0]}" and "${another[0]}" both have search, and a repository has one at most.`,
		);
	/** The key of the column of the words of each key searched. */
	const words = new Map<string, string>();
	if (searching !== undefined && !own.hasSearch)
		invalid(
			`The index "${searching[0]}" has search, which @afora/drizzle does not have on MySQL.`,
		);
	const { search: asked = [], language } = searching?.[1] ?? {};
	for (const key of asked) {
		if (!Object.hasOwn(properties, key))
			invalid(
				`The index "${searching?.[0]}" searches "${String(key)}", not a key of ${entityName}.`,
			);
		if (orderKindOf(entity as never, key) !== "text")
			invalid(
				`The index "${searching?.[0]}" searches "${key}", which does not hold a text.`,
			);
		if (
			(
				entity as unknown as { options: { sensitive: readonly string[] } }
			).options.sensitive.includes(key)
		)
			invalid(
				`The index "${searching?.[0]}" searches "${key}", which is sensitive.`,
			);
		const name = wordsNameOf(sqlNameOf(columns[key]) || key);
		if (
			name in columns ||
			Object.values(columns).some((column) => sqlNameOf(column) === name)
		)
			invalid(
				`"${key}" of ${entityName} keeps its words in the column "${name}", which another key has: rename that key, or give one of the two columns another name in overrides.`,
			);
		words.set(key, name);
	}
	for (const name of words.values()) columns[name] = own.column("text", name);
	const searchName = searchNameOf(
		tableName,
		[...words.values()],
		own,
		language,
	);

	const indexes = declaredAll.filter((each) => !isSearch(each));
	for (const [name, declared] of indexes) {
		const keys = isObject(declared)
			? [
					...(Array.isArray(declared.where) ? declared.where : []),
					...(declared.orderBy === undefined ? [] : [declared.orderBy]),
					...(declared.startsWith === undefined ? [] : [declared.startsWith]),
				]
			: [];
		if (
			!isObject(declared) ||
			!Array.isArray(declared.where) ||
			(declared.where.length === 0 &&
				declared.orderBy === undefined &&
				declared.startsWith === undefined)
		)
			invalid(`The index "${name}" must have where, a list of keys.`);
		for (const key of keys) {
			const path =
				typeof key === "string" && !(key in columns)
					? localizedPathOf(entity as never, key)
					: undefined;
			if (typeof key !== "string" || (!(key in columns) && !path))
				invalid(
					`The index "${name}" names "${String(key)}", not a key of ${entityName}.`,
				);
			if (path !== undefined && !own.indexesExpressions)
				invalid(
					`The index "${name}" names "${key}", of a localized field, which @afora/drizzle does not index on MySQL.`,
				);
			if (path !== undefined && columns[path.base]?.config.dataType !== "json")
				invalid(
					`The index "${name}" names "${key}", which is read from the JSON of "${path.base}": give it a JSON column.`,
				);
			if (isEncrypted(path?.base ?? key))
				invalid(`The index "${name}" names "${key}", which is encrypted.`);
		}
		const { startsWith, orderBy } = declared as DrizzleTableIndex;
		if (startsWith === undefined) continue;
		if (orderBy !== undefined)
			invalid(`The index "${name}" takes orderBy or startsWith, not both.`);
		if (!folded.has(startsWith))
			invalid(
				`The index "${name}" serves the start of "${startsWith}", which the option text does not have.`,
			);
	}
	/** The column of `key`, or the expression of one language of a localized field. */
	const indexed = (table: Record<string, unknown>, key: string): unknown => {
		if (key in table) return table[key];
		const { base, language } = localizedPathOf(entity as never, key) as {
			base: string;
			language: string;
		};
		return own.languageValue(
			table[base],
			language,
			languageKindOf(entity, base, language),
		);
	};
	const indexName = (name: string) =>
		own.madeName(`${tableName}_${snakeCaseOf(name)}`);
	const declaredIndexes = (table: Record<string, unknown>) =>
		indexes.map(([name, { where, startsWith, orderBy: declared }]) => {
			const orderBy =
				startsWith === undefined ? declared : folded.get(startsWith);
			const equal = where.map((key) => indexed(table, key));
			return own.orderedIndex(
				indexName(name),
				equal,
				orderBy === undefined
					? undefined
					: {
							value: indexed(table, orderBy),
							expression: !(orderBy in table),
							id: table.id,
						},
			);
		});
	const scopedUnique = (table: Record<string, unknown>) =>
		scope === undefined
			? []
			: [...unique].filter(scoped).map((key) => {
					const [first, second] = [table[scope], table[key]] as {
						name: string;
					}[];
					return own
						.uniqueIndex(
							own.madeName(
								uniqueNameOf(tableName, [
									(first as { name: string }).name,
									(second as { name: string }).name,
								]),
							),
						)
						.on(...([first, second] as [never, never]));
				});
	const pendingName = (key: string, kept: "folded" | "words" = "folded") =>
		own.madeName(pendingNameOf(tableName, key, kept));
	/** The rows still to be filled, so that looking for one costs nothing. */
	const pendingIndexes = (table: Record<string, unknown>) =>
		[
			...[...folded].map(([key, name]) => [key, name, "folded"] as const),
			...[...words].map(([key, name]) => [key, name, "words"] as const),
		].map(([key, name, kept]) => {
			const index = own.index(pendingName(key, kept));
			const marked = pendingColumns.get(name);
			return marked === undefined
				? index
						.on(table.id as never)
						.where(
							and(
								...unfilledOf(table[key] as never, table[name] as never),
							) as never,
						)
				: index.on(table[marked] as never);
		});
	const extra = (table: Record<string, unknown>) => [
		...declaredIndexes(table),
		...pendingIndexes(table),
		...own.searchIndexes(
			searchName,
			[...words.values()].map((name) => table[name]),
			language,
		),
		...scopedUnique(table),
	];
	const table = own.table(tableName, columns, extra);
	if (scope !== undefined) scopeOfTable.set(table, scope);
	if (words.size > 0)
		searchOfTable.set(table, {
			columns: words,
			name: searchName,
			...(language === undefined ? {} : { language }),
		});
	textOfTable.set(table, {
		columns: folded,
		indexes: new Set([
			...[...folded.keys()].map((key) => pendingName(key)),
			...[...words.keys()].map((key) => pendingName(key, "words")),
			...(own.searchIsIndex && words.size > 0 ? [searchName] : []),
			...indexes
				.filter(([, { startsWith }]) => startsWith !== undefined)
				.map(([name]) => indexName(name)),
		]),
		pending: new Set(pendingColumns.values()),
	});
	return table as DrizzleTableOf<Dialect>;
}
