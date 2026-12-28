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
import { and, ColumnBuilder, is, sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	doublePrecision,
	jsonb,
	type PgTableWithColumns,
	index as pgIndex,
	pgTable,
	text as pgText,
	uniqueIndex as pgUniqueIndex,
} from "drizzle-orm/pg-core";
import {
	integer,
	real,
	type SQLiteTableWithColumns,
	index as sqliteIndex,
	sqliteTable,
	text as sqliteText,
	uniqueIndex as sqliteUniqueIndex,
} from "drizzle-orm/sqlite-core";
import { foldedNameOf, unfilledOf } from "./folded";
import { languageExpression, languageKindOf } from "./localized";
import { pendingNameOf, snakeCaseOf } from "./migrate";
import { uniqueNameOf } from "./names";
import { entityNameOf } from "./provider";
import { scopeOfTable, searchOfTable, textOfTable } from "./scope-registry";
import { searchNameOf, vectorOf, wordsNameOf } from "./words";

/** The SQL dialects `drizzleTableOf` builds a table for. */
export type DrizzleDialect = "sqlite" | "postgres";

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
	// biome-ignore lint/suspicious/noExplicitAny: a column builder of either dialect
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
		: // biome-ignore lint/suspicious/noExplicitAny: the columns are known at runtime
			SQLiteTableWithColumns<any>;

/** What a key is stored as. */
type Kind = "text" | "integer" | "real" | "boolean" | "json";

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
function kindOfValue(value: unknown): Kind {
	if (typeof value === "string") return "text";
	if (typeof value === "boolean") return "boolean";
	if (typeof value === "number")
		return Number.isInteger(value) ? "integer" : "real";
	return "json";
}

/** One kind for all of `kinds`: the scalar they share, JSON otherwise. */
function joined(kinds: readonly (Kind | undefined)[]): Kind | undefined {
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
): Kind | undefined {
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
function kindOfType(type: unknown): Kind | undefined {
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

// biome-ignore lint/suspicious/noExplicitAny: a column builder of either dialect
type Builder = any;

/** The Drizzle column of a kind, by dialect. */
function builderOf(dialect: DrizzleDialect, kind: Kind, name: string): Builder {
	if (dialect === "postgres") {
		switch (kind) {
			case "text":
				return pgText(name);
			case "integer":
				return bigint(name, { mode: "number" });
			case "real":
				return doublePrecision(name);
			case "boolean":
				return boolean(name);
			case "json":
				return jsonb(name);
		}
	}
	switch (kind) {
		case "text":
			return sqliteText(name);
		case "integer":
			return integer(name);
		case "real":
			return real(name);
		case "boolean":
			return integer(name, { mode: "boolean" });
		case "json":
			return sqliteText(name, { mode: "json" });
	}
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
	const { dialect } = options;
	if (dialect !== "sqlite" && dialect !== "postgres")
		invalid('Expected dialect to be "sqlite" or "postgres".');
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

	/** The kind of `key`: of the id of the entity it references, or of its value. */
	const kindOfKey = (key: string, schema: Schema): Kind | undefined => {
		if (isEncrypted(key)) return "text";
		const target = referencedEntityOf(fields[key]);
		if (target === undefined) return kindOf(schema, defs);
		const ref = typeof schema.$ref === "string" ? schema.$ref : undefined;
		const def = ref ? defs[ref.replace(/^#\/\$defs\//, "")] : undefined;
		const id = (def?.properties as Record<string, Schema> | undefined)?.id;
		return id ? kindOf(id, defs) : "text";
	};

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
				if (serial) {
					return dialect === "postgres"
						? bigint(name, { mode: "number" })
								.primaryKey()
								.generatedAlwaysAsIdentity()
						: integer(name).primaryKey({ autoIncrement: true });
				}
				const kind = kindOf(schema, defs) ?? "text";
				return builderOf(
					dialect,
					kind === "json" ? "text" : kind,
					name,
				).primaryKey();
			}
			const kind = kindOfKey(key, schema);
			if (kind === undefined) {
				return invalid(
					`"${key}" of ${entityName} has no SQL mapping (its value is not JSON): give it a column in overrides.`,
				);
			}
			let column = builderOf(dialect, kind, name);
			// Always written: createdAt, version; the other identity keys and
			// expiresAt may be missing, and so may an optional key.
			const notNull =
				key === "createdAt" ||
				key === "version" ||
				(!identity.has(key) && schema.readOnly !== true && required.has(key));
			if (notNull) column = column.notNull();
			if (unique.has(key) && !scoped(key)) column = column.unique();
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
			builderOf(dialect, "integer", name),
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
	for (const name of folded.values())
		columns[name] = builderOf(dialect, "text", name);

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
	for (const name of words.values())
		columns[name] = builderOf(dialect, "text", name);
	const searchName = searchNameOf(
		tableName,
		[...words.values()],
		dialect === "postgres",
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
		return languageExpression(
			table[base],
			language,
			languageKindOf(entity, base, language),
			dialect === "postgres",
		);
	};
	const declaredIndexes = (table: Record<string, unknown>) =>
		indexes.map(([name, { where, startsWith, orderBy: declared }]) => {
			const orderBy =
				startsWith === undefined ? declared : folded.get(startsWith);
			const make = dialect === "postgres" ? pgIndex : sqliteIndex;
			const equal = where.map((key) => indexed(table, key));
			const indexName = `${tableName}_${snakeCaseOf(name)}`;
			if (dialect !== "postgres" || orderBy === undefined)
				return make(indexName).on(
					...([
						...equal,
						...(orderBy === undefined ? [] : [indexed(table, orderBy)]),
					] as [never, ...never[]]),
				);
			// The order the provider asks for, so that the index serves it.
			const ordered =
				orderBy in table
					? orderedColumns(table[orderBy], table.id)
					: [
							sql`${indexed(table, orderBy)} ASC NULLS FIRST`,
							// The id alone, as `orderedColumns` writes it for a key that is it.
							...orderedColumns(table.id, table.id),
						];
			return pgIndex(indexName).on(
				...([...equal, ...ordered] as [never, ...never[]]),
			);
		});
	const scopedUnique = (table: Record<string, unknown>) =>
		scope === undefined
			? []
			: [...unique].filter(scoped).map((key) => {
					const make =
						dialect === "postgres" ? pgUniqueIndex : sqliteUniqueIndex;
					const [first, second] = [table[scope], table[key]] as {
						name: string;
					}[];
					return make(
						uniqueNameOf(tableName, [
							(first as { name: string }).name,
							(second as { name: string }).name,
						]),
					).on(...([first, second] as [never, never]));
				});
	const pendingName = (key: string, kept: "folded" | "words" = "folded") =>
		pendingNameOf(tableName, key, kept);
	/** The rows still to be filled, so that looking for one costs nothing. */
	const pendingIndexes = (table: Record<string, unknown>) =>
		[
			...[...folded].map(([key, name]) => [key, name, "folded"] as const),
			...[...words].map(([key, name]) => [key, name, "words"] as const),
		].map(([key, name, kept]) =>
			(dialect === "postgres" ? pgIndex : sqliteIndex)(pendingName(key, kept))
				.on(table.id as never)
				.where(
					and(
						...unfilledOf(table[key] as never, table[name] as never),
					) as never,
				),
		);
	const extra = (table: Record<string, unknown>) => [
		...declaredIndexes(table),
		...pendingIndexes(table),
		// On SQLite it is no index of the table: `searchStatementsOf` makes it.
		...(dialect === "postgres" && words.size > 0
			? [
					pgIndex(searchName).using(
						"gin",
						vectorOf(
							[...words.values()].map((name) => table[name]),
							language,
						) as never,
					),
				]
			: []),
		...scopedUnique(table),
	];
	const table =
		dialect === "postgres"
			? pgTable(tableName, columns, extra as never)
			: sqliteTable(tableName, columns, extra as never);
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
			...(dialect === "postgres" && words.size > 0 ? [searchName] : []),
			...indexes
				.filter(([, { startsWith }]) => startsWith !== undefined)
				.map(([name]) => `${tableName}_${snakeCaseOf(name)}`),
		]),
	});
	return table as DrizzleTableOf<Dialect>;
}

/** Whether a Postgres column is text, which `COLLATE "C"` applies to. */
const isPgText = (column: unknown): boolean =>
	/^Pg(Text|Varchar|Char)/.test((column as { columnType: string }).columnType);

/**
 * The tail of a Postgres index that serves an `orderBy` as the provider asks
 * for it (`orderOf` in provider.ts): the key ascending with missing values
 * first (read backwards it is descending with them last), then the id. Text
 * is bytewise, `COLLATE "C"`, as in the query; other types carry no
 * collation. A collated key is an expression, whose order drizzle-kit writes
 * as it is given. The id is never missing, so it is ordered without saying
 * where missing values go, in the query too.
 */
function orderedColumns(key: unknown, id: unknown): unknown[] {
	const last = isPgText(id)
		? (id as { op(value: string): unknown }).op('COLLATE "C"')
		: id;
	// The key can be the id itself (the same column object): once is enough.
	if (key === id) return [last];
	const ordered = (column: unknown) =>
		(column as { asc(): { nullsFirst(): unknown } }).asc().nullsFirst();
	// `.op()` writes the collation as the operator class of the column, which
	// drizzle-kit reads back as the same index; a `sql` expression would read
	// back as a plain column, and `push` would drop and recreate it on each run.
	const head = isPgText(key)
		? (ordered(key) as { op(value: string): unknown }).op(
				'COLLATE "C" ASC NULLS FIRST',
			)
		: ordered(key);
	return [head, last];
}
